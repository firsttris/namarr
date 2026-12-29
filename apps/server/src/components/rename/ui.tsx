import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "../ui";

/** An action in running text: accent, no frame, big enough for a finger. */
export function LinkButton({ className, type = "button", ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      className={cx(
        "inline-flex min-h-9 cursor-pointer items-center border-0 bg-transparent p-0 text-[13px] font-medium text-accent hover:text-accent-soft disabled:cursor-default disabled:opacity-50 pointer-coarse:min-h-11",
        className,
      )}
      {...rest}
    />
  );
}

/** A tick as the list draws it; the button or label around it carries the state. */
export function Tick({ state }: { state: boolean | "mixed" | "failed" }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        "grid h-5 w-5 flex-none place-items-center rounded-[5px] border text-[13px] leading-none font-bold",
        state === "failed"
          ? "border-danger bg-danger/15 text-danger"
          : state
            ? "border-accent-fill bg-accent-fill text-accent-ink"
            : "border-line-3",
      )}
    >
      {state === "failed" ? "!" : state === "mixed" ? "–" : state ? "✓" : ""}
    </span>
  );
}

/** A card of the page: the framed block everything on it lives in. */
export function Card({
  label,
  children,
  tone,
  className,
  role,
  question,
}: {
  label?: string;
  children: ReactNode;
  tone?: "ask" | "ok" | "bad";
  className?: string;
  role?: "status" | "alert";
  /** Waits for an answer: where the keyboard goes after the one before. */
  question?: boolean;
}) {
  return (
    <section
      aria-label={label}
      role={role}
      data-question={question || undefined}
      className={cx(
        "rounded-xl border bg-panel",
        tone === "ask" ? "border-accent/60" : tone === "ok" ? "border-ok/40" : tone === "bad" ? "border-danger/50" : "border-line",
        className,
      )}
    >
      {children}
    </section>
  );
}
