import type { KeyboardEvent } from "react";
import { cx } from "./ui";

/** The id of a tab's panel, for `aria-controls` / `aria-labelledby`. */
export const tabPanelId = (prefix: string, id: string) => `${prefix}-panel-${id}`;
export const tabId = (prefix: string, id: string) => `${prefix}-tab-${id}`;

/**
 * Tabs in the look of the mode switch. Arrow keys, Home and End move between them (WAI-ARIA tabs
 * pattern); only the chosen tab is in the tab order.
 */
export function Tabs<T extends string>({
  label,
  prefix,
  tabs,
  value,
  onChange,
}: {
  label: string;
  prefix: string;
  tabs: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}) {
  const move = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1;
    const next = { ArrowRight: index === last ? 0 : index + 1, ArrowLeft: index === 0 ? last : index - 1, Home: 0, End: last }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    onChange(tabs[next]!.id);
    document.getElementById(tabId(prefix, tabs[next]!.id))?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className="flex w-fit flex-wrap rounded-[10px] border border-line-2 bg-card p-1">
      {tabs.map((tab, i) => (
        <button
          key={tab.id}
          id={tabId(prefix, tab.id)}
          type="button"
          role="tab"
          aria-selected={value === tab.id}
          aria-controls={tabPanelId(prefix, tab.id)}
          tabIndex={value === tab.id ? 0 : -1}
          onClick={() => onChange(tab.id)}
          onKeyDown={(e) => move(e, i)}
          className={cx(
            "h-9 cursor-pointer rounded-[7px] border-0 px-4 text-[13px]",
            value === tab.id ? "bg-toggle font-semibold text-strong" : "bg-transparent text-soft",
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
