import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { HISTORY_SEARCH_MAX } from "~/lib/constants";
import type { Period } from "~/lib/period";
import * as m from "~/paraglide/messages";
import { PeriodPicker } from "./PeriodPicker";
import { cx, inputClass, Select } from "./ui";

/** "Reset filters" goes away with them: the focus moves to "all" before it does. */
export const focusAll = () => document.querySelector<HTMLElement>("[data-all]")?.focus();

/** Typing pauses this long before the search goes into the address. */
const PAUSE = 300;

/**
 * The one row of filters of both views of the history: the state, the period, a kind and a search. Everything is
 * held by the address; this only shows it.
 */
export function HistoryFilters<S extends string>({
  states,
  state,
  onState,
  period,
  onPeriod,
  kind,
  search,
}: {
  /** The state buttons, the first one "all" (undefined). */
  states: { value: S | undefined; label: string }[];
  state: S | undefined;
  onState: (state: S | undefined) => void;
  period: Period;
  onPeriod: (p: Period) => void;
  kind: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void };
  search: { placeholder: string; onChange: (value: string) => void };
}) {
  // The address is ahead of the route's search, which waits for the answer
  const asked = useRouterState({ select: (s) => (s.location.search as { q?: string }).q ?? "" });
  const [text, setText] = useState(asked);
  // Back, forward and "reset" change the address too; what is being typed stays
  const sent = useRef(asked);
  useEffect(() => {
    if (asked === sent.current) return;
    sent.current = asked;
    setText(asked);
  }, [asked]);
  const send = useRef(search.onChange);
  send.current = search.onChange;
  const submit = (value: string) => {
    if (value === sent.current) return;
    sent.current = value;
    send.current(value);
  };
  const submitted = useRef(submit);
  submitted.current = submit;
  useEffect(() => {
    const timer = setTimeout(() => submitted.current(text.trim()), PAUSE);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div role="group" aria-label={m.history_state()} className="flex flex-wrap gap-2">
        {states.map((s) => (
          <button
            key={s.value ?? "all"}
            type="button"
            aria-pressed={state === s.value}
            data-all={s.value === undefined || undefined}
            onClick={() => onState(s.value)}
            className={cx(
              "inline-flex h-9 cursor-pointer items-center rounded-full border px-3.5 text-[13px] pointer-coarse:h-11",
              state === s.value
                ? "border-accent bg-accent/10 font-medium text-accent"
                : "border-line-2 bg-transparent text-muted hover:border-line-hover hover:text-strong",
            )}
          >
            {s.label}
          </button>
        ))}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full">
        <PeriodPicker value={period} onChange={onPeriod} />
        <Select aria-label={kind.label} value={kind.value} onChange={(e) => kind.onChange(e.target.value)}>
          {kind.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
        <form
          role="search"
          className="flex min-w-0 flex-grow sm:flex-grow-0"
          onSubmit={(e) => {
            e.preventDefault();
            submit(text.trim());
          }}
        >
          <input
            type="search"
            maxLength={HISTORY_SEARCH_MAX}
            aria-label={search.placeholder}
            spellCheck={false}
            autoComplete="off"
            className={cx(inputClass, "w-full sm:w-56")}
            placeholder={search.placeholder}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </form>
      </div>
    </div>
  );
}
