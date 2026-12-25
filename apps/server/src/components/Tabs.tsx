import { type KeyboardEvent, useEffect, useRef } from "react";
import { cx, segmentClass, segmentGroupClass } from "./ui";

/** The id of a tab's panel, for `aria-controls` / `aria-labelledby`. */
export const tabPanelId = (prefix: string, id: string) => `${prefix}-panel-${id}`;
export const tabId = (prefix: string, id: string) => `${prefix}-tab-${id}`;

/**
 * Tabs in the look of every segmented switch (segmentClass). Arrow keys, Home and End move between them (WAI-ARIA tabs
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
  // A tab chosen by a link may lie beyond the edge of a narrow screen
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tab = document.getElementById(tabId(prefix, value));
    if (row.current && tab) row.current.scrollLeft = tab.offsetLeft - (row.current.clientWidth - tab.offsetWidth) / 2;
  }, [prefix, value]);
  const move = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1;
    const next = { ArrowRight: index === last ? 0 : index + 1, ArrowLeft: index === 0 ? last : index - 1, Home: 0, End: last }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    onChange(tabs[next]!.id);
    document.getElementById(tabId(prefix, tabs[next]!.id))?.focus();
  };
  return (
    // One row; on a narrow screen it scrolls sideways instead of wrapping over the page
    <div ref={row} role="tablist" aria-label={label} className={cx(segmentGroupClass(), "relative overflow-x-auto")}>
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
          className={segmentClass(value === tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
