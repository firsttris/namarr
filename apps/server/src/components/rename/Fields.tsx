import type { ReactNode } from "react";
import * as m from "~/paraglide/messages";
import { cx } from "../ui";

export type Field = { id: string; label: string; value: string };

/** The row of fields of a way: what is set, and one of them folded out below. */
export function Fields({
  fields,
  open,
  onOpen,
  children,
}: {
  fields: Field[];
  open?: string;
  onOpen: (id: string | undefined) => void;
  children?: ReactNode;
}) {
  return (
    <section aria-label={m.rename_howNames()} className="overflow-hidden rounded-xl border border-line bg-panel">
      <div className="flex flex-wrap">
        {fields.map((f) => (
          <button
            key={f.id}
            type="button"
            aria-expanded={open === f.id}
            aria-controls="rename-field"
            onClick={() => onOpen(open === f.id ? undefined : f.id)}
            className={cx(
              "flex min-h-14 min-w-0 flex-[1_1_11rem] cursor-pointer items-center gap-2.5 border-0 border-b-2 border-solid px-4 py-2 text-left text-ink hover:bg-hover sm:px-5",
              open === f.id ? "border-accent bg-active/30" : "border-transparent bg-transparent",
            )}
          >
            <span className="min-w-0 flex-1">
              <span className="block text-xs text-muted">{f.label}</span>
              <span className="block text-sm font-medium [overflow-wrap:anywhere]">{f.value}</span>
            </span>
            <span aria-hidden="true" className="text-muted">
              {open === f.id ? "▴" : "▾"}
            </span>
          </button>
        ))}
      </div>
      <div id="rename-field">{open && <div className="border-t border-line">{children}</div>}</div>
    </section>
  );
}
