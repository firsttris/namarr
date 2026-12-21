import { cx } from "./ui";

/*
 * Small charts for the key figures of the start page, after Speicherstadt/steuerzentrale
 * (apps/web/src/teile/diagramme.tsx): plain boxes, no chart library. Colour only where it means
 * something: what is fine is in the text colour, what needs you in the accent (like the frame of the
 * card "Inbox open"), what is missing or the rest of a whole only the frame. Every chart repeats what
 * the text beside it says, so it is hidden from screen readers; each part names itself in a tooltip.
 */

export type Tone = "fine" | "you" | "empty";

const FILL: Record<Tone, string> = {
  fine: "border-ink bg-ink",
  you: "border-accent bg-accent",
  empty: "border-line-3",
};

/** Shares of a whole as one bar, in the order given; empty shares take no room. */
export function Shares({ parts }: { parts: { name: string; value: number; tone: Tone }[] }) {
  const total = Math.max(
    1,
    parts.reduce((s, p) => s + p.value, 0),
  );
  return (
    <div aria-hidden="true" className="flex h-3 w-full gap-[3px]" data-testid="shares">
      {parts
        .filter((p) => p.value > 0)
        .map((p) => (
          <span
            key={p.name}
            title={`${p.name}: ${p.value}`}
            data-tone={p.tone}
            className={cx("h-full min-w-1.5 basis-0 rounded-full border", FILL[p.tone])}
            style={{ flexGrow: p.value / total }}
          />
        ))}
    </div>
  );
}

/**
 * One bar per day, its height the day's count against the busiest day; a day without any is only a
 * thin line in the frame colour. `name` names the day and its count in a tooltip.
 */
export function DayBars({ days }: { days: { name: string; value: number }[] }) {
  const max = Math.max(1, ...days.map((d) => d.value));
  return (
    <div aria-hidden="true" className="flex h-8 w-full items-end gap-[3px]" data-testid="day-bars">
      {days.map((d) => (
        <span key={d.name} title={d.name} className="flex h-full min-w-[3px] flex-1 items-end">
          <span
            className={cx("w-full rounded-[2px]", d.value ? "bg-ink" : "bg-line-3")}
            style={{ height: d.value ? `${Math.max(12, (d.value / max) * 100)}%` : "2px" }}
          />
        </span>
      ))}
    </div>
  );
}
