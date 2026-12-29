import { useState } from "react";
import type { NamedRule } from "~/lib/rule-list";
import * as m from "~/paraglide/messages";
import { LinkButton } from "../rename/ui";
import { cx, inputClass } from "../ui";

type Props = {
  list: NamedRule[];
  /** What the rule would make of a sample file; absent: not shown. */
  preview: (rule: NamedRule) => string;
  onOpen: (rule: NamedRule) => void;
  onNew: () => void;
  /** The rule in use; with `onChoose` a click takes a rule, a second one lets it go. */
  chosen?: string;
  onChoose?: (rule: NamedRule) => void;
  /** More actions beside "+ Eigene Regel". */
  actions?: React.ReactNode;
};

/** Rules with a search, own ones first: to choose one on the rename page, to open one under Formats. */
export function RuleList({ list, preview, onOpen, onNew, chosen, onChoose, actions }: Props) {
  const [q, setQ] = useState("");
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = list.filter((r) => words.every((w) => r.name.toLowerCase().includes(w)));
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3 sm:px-5">
        <input
          type="search"
          aria-label={m.rules_search()}
          placeholder={m.rules_search()}
          spellCheck={false}
          autoComplete="off"
          className={cx(inputClass, "h-11 flex-[0_1_18rem] text-sm")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <span className="flex-grow" />
        {actions}
        <button
          type="button"
          onClick={onNew}
          className="min-h-11 cursor-pointer rounded-lg border border-btn-line bg-panel-2 px-3.5 text-[13px] font-medium whitespace-nowrap text-ink hover:border-line-hover hover:bg-btn-hover"
        >
          {m.rules_new()}
        </button>
      </div>
      <ul aria-label={m.rules_title()} className={cx("m-0 list-none p-0", onChoose && "max-h-80 overflow-y-auto overscroll-contain")}>
        {!shown.length && <li className="px-5 py-3 text-sm text-muted">{m.rules_noneFound()}</li>}
        {shown.map((rule) => {
          const on = chosen === rule.id;
          const body = (
            <>
              <span className={cx("min-w-0 flex-[1_1_12rem] text-sm font-medium [overflow-wrap:anywhere]", on && "text-accent")}>
                {rule.name}
                {rule.own && (
                  <>
                    {" "}
                    <span className="ml-1 text-xs font-normal text-muted">{m.rules_own()}</span>
                  </>
                )}
              </span>
              <span className="min-w-0 flex-[1_1_16rem] font-mono text-xs text-muted [overflow-wrap:anywhere]">{preview(rule)}</span>
            </>
          );
          return (
            <li key={rule.id} className={cx("flex items-center border-b border-row", on && "bg-selected")}>
              {onChoose ? (
                <>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => onChoose(rule)}
                    className="flex min-h-12 min-w-0 flex-1 cursor-pointer flex-wrap items-center gap-x-3.5 gap-y-0.5 border-0 bg-transparent py-1.5 pl-4 text-left text-ink hover:bg-hover sm:pl-5"
                  >
                    <span
                      aria-hidden="true"
                      className={cx(
                        "h-[18px] w-[18px] flex-none rounded-full",
                        on ? "border-[6px] border-accent-fill" : "border border-line-3",
                      )}
                    />
                    {body}
                  </button>
                  <LinkButton
                    className="flex-none px-4 sm:px-5"
                    aria-label={m.rules_openNamed({ name: rule.name })}
                    onClick={() => onOpen(rule)}
                  >
                    {m.rules_open()}
                  </LinkButton>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpen(rule)}
                  className="flex min-h-[52px] w-full min-w-0 cursor-pointer flex-wrap items-center gap-x-3.5 gap-y-0.5 border-0 bg-transparent px-4 py-1.5 text-left text-ink hover:bg-hover sm:px-5"
                >
                  {body}
                  <span aria-hidden="true" className="text-muted">
                    ›
                  </span>
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
