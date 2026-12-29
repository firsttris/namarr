import type { Problem, TemplateSegment, Values } from "@namarr/core/formatter";
import type { MouseEvent } from "react";
import { GROUP_HOT, groupOf, problemText, tokenClass, tokenLabel } from "~/lib/format-tokens";
import * as m from "~/paraglide/messages";
import { cx } from "../ui";
import type { FormatFieldState } from "./useFormatField";

type Props = {
  field: FormatFieldState;
  id: string;
  readOnly?: boolean;
  hot: string;
  onHot: (token: string) => void;
  /** Values of the file shown, for the suggestions. */
  values?: Values;
  unloaded?: string[];
  /** Stretches a condition leaves out for this file. */
  unused?: { start: number; end: number }[];
  /** Where a token stands that has no value for this file. */
  missing?: Set<number>;
};

/** Both the text and its coloured copy behind it: they have to break alike. */
const TEXT =
  "box-border m-0 w-full px-3 py-2.5 font-mono text-sm leading-7 whitespace-pre-wrap [overflow-wrap:anywhere] pointer-coarse:text-base";

export const valueText = (token: string, values: Values | undefined, unloaded?: string[]): string => {
  // Not there yet is not missing
  if (!values) return "…";
  const value = values[token];
  if (value !== undefined && value !== "") return String(value);
  return unloaded?.includes(token) ? m.formats_unloaded() : m.formats_missing();
};

function Coloured({
  segment,
  template,
  problem,
  hot,
  unused,
  missing,
}: {
  segment: TemplateSegment;
  template: string;
  problem?: Problem;
  hot: string;
  unused: boolean;
  missing: boolean;
}) {
  const { type, name } = segment;
  const group = name ? groupOf(name) : undefined;
  const marked = group && name === hot ? GROUP_HOT[group] : "";
  return (
    <span
      data-token={name}
      className={cx(
        "rounded-sm",
        problem
          ? "bg-danger/15 text-danger underline decoration-wavy"
          : unused
            ? cx("text-faint", marked)
            : type === "token"
              ? tokenClass(name, hot)
              : type === "text" || type === "escape"
                ? "text-ink"
                : cx("text-muted", marked),
        missing && "line-through",
      )}
    >
      {template.slice(segment.start, segment.end)}
    </span>
  );
}

/** The template as a text field coloured by its tokens, with suggestions after `{` and its mistakes in words. */
export function FormatField({ field, id, readOnly, hot, onHot, values, unloaded, unused = [], missing }: Props) {
  const { area, value, segments, shown, suggest, options, active } = field;
  const caretToken = () => {
    const at = area.current?.selectionStart ?? -1;
    return segments.find((s) => s.name && at > s.start && at < s.end)?.name ?? "";
  };
  // The coloured copy lies behind the field: what is under the pointer is found there
  const point = (e: MouseEvent) => {
    const under = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el instanceof HTMLElement && el.dataset.token);
    onHot((under as HTMLElement | undefined)?.dataset.token ?? "");
  };
  const listId = `${id}-suggest`;
  const problemsId = `${id}-problems`;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative">
        <label htmlFor={id} className="sr-only">
          {m.template_label()}
        </label>
        <div
          className={cx("relative rounded-lg border bg-field focus-within:border-accent", field.error ? "border-danger" : "border-line-3")}
        >
          <div aria-hidden="true" className={cx(TEXT, "min-h-12 forced-colors:invisible")}>
            {segments.map((segment) => (
              <Coloured
                key={segment.start}
                segment={segment}
                template={value}
                problem={shown.find((p) => p.start === segment.start)}
                hot={hot}
                unused={unused.some((u) => segment.start >= u.start && segment.end <= u.end)}
                missing={Boolean(missing?.has(segment.start))}
              />
            ))}
            {"\u200b"}
          </div>
          <textarea
            id={id}
            ref={area}
            value={value}
            readOnly={readOnly}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            onChange={(e) => field.input(e.target.value, e.target.selectionStart)}
            onKeyDown={field.keyDown}
            onPointerDown={field.point}
            onSelect={() => {
              field.select();
              if (document.activeElement === area.current) onHot(caretToken());
            }}
            onFocus={field.select}
            onBlur={() => {
              field.blur();
              onHot("");
            }}
            onMouseMove={point}
            onMouseLeave={() => onHot(document.activeElement === area.current ? caretToken() : "")}
            aria-autocomplete="list"
            aria-invalid={field.error ? true : undefined}
            aria-describedby={shown.length ? problemsId : undefined}
            // Only while the list is there: a reference to a missing id names nothing
            aria-controls={options.length ? listId : undefined}
            aria-activedescendant={options.length ? `${id}-opt-${active}` : undefined}
            className={cx(
              TEXT,
              "absolute inset-0 h-full resize-none overflow-hidden rounded-lg border-0 bg-transparent text-transparent caret-strong focus:outline-none forced-colors:text-[CanvasText]",
            )}
          />
        </div>
        {/* Says once that suggestions are there; arrow keys move through them */}
        <span role="status" className="sr-only">
          {options.length ? m.template_suggestions({ n: options.length }) : ""}
        </span>
        {options.length > 0 && (
          <div
            id={listId}
            role="listbox"
            className="absolute top-full left-0 z-20 mt-1 w-96 max-w-full rounded-lg border border-line-3 bg-panel-2 p-1 shadow-xl"
          >
            {options.map((t, i) => (
              <div
                key={t}
                id={`${id}-opt-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  field.take(t);
                }}
                className={cx(
                  "flex min-h-8 cursor-pointer items-baseline gap-2 rounded px-2 py-1.5 text-xs text-ink pointer-coarse:min-h-11",
                  i === active ? "bg-toggle" : "bg-transparent",
                )}
              >
                <span className={cx("font-mono", tokenClass(t, ""))}>{`{${suggest!.prefix}${t}}`}</span>
                <span className="flex-grow">
                  {suggest!.prefix === "?"
                    ? m.why_onlyIf({ name: tokenLabel(t) })
                    : suggest!.prefix === "!"
                      ? m.why_onlyIfNot({ name: tokenLabel(t) })
                      : tokenLabel(t)}
                </span>
                {values && <span className="max-w-[45%] truncate text-muted">{valueText(t, values, unloaded)}</span>}
              </div>
            ))}
          </div>
        )}
      </div>
      {shown.length > 0 && (
        <div id={problemsId} role="alert" className="text-[13px] text-danger">
          {/* What breaks the format first; after that only what is its own mistake, not a consequence */}
          {[...(field.error ? [field.error] : []), ...shown.filter((p) => p.code === "unknownToken")].map((p) => (
            <div key={`${p.start}-${p.code}`}>{problemText(p, field.kind)}</div>
          ))}
        </div>
      )}
    </div>
  );
}
