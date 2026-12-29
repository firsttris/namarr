import type { Rule } from "@namarr/core/rules";
import { type ReactNode, useId, useRef, useState } from "react";
import { num } from "~/lib/format";
import { localeOf, pickMsg } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import { explainPattern, type PatternPart } from "~/lib/regex-explain";
import * as m from "~/paraglide/messages";
import { LinkButton } from "../rename/ui";
import { cx, inputClass, Select } from "../ui";

/** A new step of each kind, in the order of the select. */
export const NEW_STEPS: Record<Rule["type"], Rule> = {
  replace: { type: "replace", find: "", replace: "" },
  insert: { type: "insert", text: "", position: "start" },
  remove: { type: "remove", from: 0, count: 1 },
  cutAfter: { type: "cutAfter", pattern: "" },
  rearrange: { type: "rearrange", delimiter: " - ", pattern: "$2 - $1" },
  strip: { type: "strip", symbols: true },
  case: { type: "case", mode: "title" },
  separators: { type: "separators", separator: " " },
  cleanup: { type: "cleanup", brackets: true, spaces: true },
  transliterate: { type: "transliterate" },
  extension: { type: "extension", case: "lower" },
  numbering: { type: "numbering", start: 1, step: 1, padding: 2, position: "start", separator: " - " },
  pad: { type: "pad", digits: 2 },
  metadata: { type: "metadata", template: "{date:YYYY-MM-DD HH-mm-ss}", position: "replace" },
  date: { type: "date", format: "YYYY-MM-DD", position: "start", separator: " " },
  list: { type: "list", names: [] },
};

/** The step's pattern, where it searches with one. */
const patternOf = (rule: Rule) =>
  rule.type === "replace" && rule.regex ? rule.find : rule.type === "cutAfter" && rule.regex ? rule.pattern : undefined;

const BLOCKS: [() => string, string, string][] = [
  [m.regex_blockDigits, "\\d+", "text-tok-num"],
  [m.regex_blockLetters, "[A-Za-z]+", "text-tok-title"],
  [m.regex_blockAnything, ".*", "text-tok-qual"],
  [m.regex_blockSpace, "\\s", "text-tok-qual"],
  [m.regex_blockStart, "^", "text-tok-id"],
  [m.regex_blockEnd, "$", "text-tok-id"],
  [m.regex_blockGroup, "(.+)", "text-tok-name"],
];

const INK: Partial<Record<PatternPart["kind"], string>> = {
  digit: "text-tok-num",
  letter: "text-tok-title",
  class: "text-tok-title",
  any: "text-tok-qual",
  space: "text-tok-qual",
  start: "text-tok-id",
  end: "text-tok-id",
  or: "text-tok-id",
  open: "text-tok-name",
  close: "text-tok-name",
};

function meaning(part: PatternPart): string {
  const what = {
    start: m.regex_start,
    end: m.regex_end,
    or: m.regex_or,
    open: () => m.regex_open({ n: part.value ?? "" }),
    group: m.regex_group,
    close: m.regex_close,
    digit: m.regex_digit,
    letter: m.regex_letter,
    space: m.regex_space,
    boundary: m.regex_boundary,
    class: () => m.regex_class({ chars: part.value ?? "" }),
    any: m.regex_any,
    text: () => m.regex_text({ text: part.value ?? "" }),
    times: () => m.regex_times({ times: part.value ?? "" }),
  }[part.kind]();
  const repeat = part.repeat === "+" ? m.regex_oneOrMore : part.repeat === "*" ? m.regex_anyNumber : part.repeat && m.regex_optional;
  return repeat ? `${what}, ${repeat()}` : what;
}

type Props = {
  rule: Rule;
  /** A patch of this step; `replaceWith` for another kind of step. */
  onChange: (patch: Partial<Rule>) => void;
  replaceWith: (rule: Rule) => void;
  /** Before the fields, in the same row: the select for the kind. */
  label?: string;
};

/** The fields of one step: what should happen, the two or three things it needs, the rest behind "Mehr". */
export function StepFields({ rule, onChange, replaceWith }: Props) {
  const uid = useId();
  const [more, setMore] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const set = (patch: Record<string, unknown>) => onChange(patch as Partial<Rule>);

  const wrap = (key: string, label: string, grow: string, control: (id: string) => ReactNode) => (
    <div className={cx("flex min-w-0 flex-col gap-1", grow)}>
      <label htmlFor={`${uid}-${key}`} className="text-[13px] text-muted">
        {label}
      </label>
      {control(`${uid}-${key}`)}
    </div>
  );
  const text = (key: string, label: string, value: string | undefined, placeholder?: string) =>
    wrap(key, label, "flex-[1_1_11rem]", (id) => (
      <input
        id={id}
        ref={key === "find" || key === "pattern" ? field : undefined}
        className={cx(inputClass, "h-11 w-full font-mono text-sm")}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        placeholder={placeholder}
        value={value ?? ""}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    ));
  const number = (key: string, label: string, value: number | undefined) =>
    wrap(key, label, "flex-[0_1_8rem]", (id) => (
      <input
        id={id}
        type="number"
        className={cx(inputClass, "h-11 w-full font-mono text-sm")}
        value={value ?? 0}
        onChange={(e) => set({ [key]: Number(e.target.value) })}
      />
    ));
  const select = (key: string, label: string, value: string, options: [string, string][], pick?: (v: string) => void) =>
    wrap(key, label, "flex-[0_1_auto]", (id) => (
      <Select id={id} className="h-11" value={value} onChange={(e) => (pick ? pick(e.target.value) : set({ [key]: e.target.value }))}>
        {options.map(([v, name]) => (
          <option key={v} value={v}>
            {name}
          </option>
        ))}
      </Select>
    ));
  const check = (key: string, label: string, value: boolean | undefined) => (
    <label key={key} className="flex min-h-11 items-center gap-2 text-[13px] text-soft">
      <input type="checkbox" checked={Boolean(value)} onChange={(e) => set({ [key]: e.target.checked })} />
      {label}
    </label>
  );
  const ends: [string, string][] = [
    ["start", m.rules_start()],
    ["end", m.rules_end()],
  ];
  const sorts: [string, string][] = [
    ["list", m.rules_orderList()],
    ["name", m.rules_orderName()],
  ];

  const fields: ReactNode[] = [];
  const checks: ReactNode[] = [];
  const hidden: ReactNode[] = [];
  const hints: string[] = [];
  switch (rule.type) {
    case "replace":
      fields.push(
        text("find", m.rules_find(), rule.find, m.rules_findExample()),
        text("replace", m.rules_replace(), rule.replace, m.rules_replaceExample()),
      );
      checks.push(check("regex", m.rules_regex(), rule.regex));
      hidden.push(
        check("caseSensitive", m.rules_caseSensitive(), rule.caseSensitive),
        <label key="first" className="flex min-h-11 items-center gap-2 text-[13px] text-soft">
          <input type="checkbox" checked={rule.all === false} onChange={(e) => set({ all: e.target.checked ? false : undefined })} />
          {m.rules_firstOnly()}
        </label>,
      );
      break;
    case "insert":
      fields.push(
        text("text", m.rules_text(), rule.text),
        select(
          "position",
          m.rules_position(),
          String(rule.position),
          [
            ...ends,
            // A number from a file of rules stays what it is
            ...(typeof rule.position === "number" ? ([[String(rule.position), num(rule.position, localeOf())]] as [string, string][]) : []),
          ],
          (v) => set({ position: v === "start" || v === "end" ? v : Number(v) }),
        ),
      );
      break;
    case "remove":
      fields.push(number("count", m.rules_count(), rule.count), number("from", m.rules_from(), rule.from));
      checks.push(check("fromEnd", m.rules_fromEnd(), rule.fromEnd));
      break;
    case "cutAfter":
      fields.push(text("pattern", m.rules_cutFrom(), rule.pattern));
      checks.push(check("regex", m.rules_regex(), rule.regex));
      hidden.push(check("keepMatch", m.rules_keepMatch(), rule.keepMatch));
      break;
    case "rearrange":
      fields.push(text("delimiter", m.rules_delimiter(), rule.delimiter), text("pattern", m.rules_newOrder(), rule.pattern));
      hints.push(m.rules_rearrangeHint());
      break;
    case "strip":
      checks.push(check("digits", m.rules_stripDigits(), rule.digits), check("symbols", m.rules_stripSymbols(), rule.symbols));
      fields.push(text("chars", m.rules_stripChars(), rule.chars));
      break;
    case "case":
      fields.push(
        select("mode", m.rules_mode(), rule.mode, [
          ["title", m.rules_caseTitle()],
          ["sentence", m.rules_caseSentence()],
          ["lower", m.rules_caseLower()],
          ["upper", m.rules_caseUpper()],
        ]),
      );
      break;
    case "separators":
      fields.push(text("separator", m.rules_separator(), rule.separator));
      break;
    case "cleanup":
      checks.push(
        <label key="brackets" className="flex min-h-11 items-center gap-2 text-[13px] text-soft">
          <input type="checkbox" checked={rule.brackets !== false} onChange={(e) => set({ brackets: e.target.checked })} />
          {m.rules_brackets()}
        </label>,
        check("separators", m.rules_dotsToSpaces(), rule.separators),
        <label key="spaces" className="flex min-h-11 items-center gap-2 text-[13px] text-soft">
          <input type="checkbox" checked={rule.spaces !== false} onChange={(e) => set({ spaces: e.target.checked })} />
          {m.rules_tidySpaces()}
        </label>,
      );
      break;
    case "transliterate":
      checks.push(
        <label key="diacritics" className="flex min-h-11 items-center gap-2 text-[13px] text-soft">
          <input type="checkbox" checked={rule.stripDiacritics !== false} onChange={(e) => set({ stripDiacritics: e.target.checked })} />
          {m.rules_stripDiacritics()}
        </label>,
      );
      break;
    case "extension":
      fields.push(
        select(
          "case",
          m.rules_mode(),
          rule.case ?? "",
          [
            ["", m.rules_unchanged()],
            ["lower", m.rules_caseLower()],
            ["upper", m.rules_caseUpper()],
          ],
          (v) => set({ case: v || undefined }),
        ),
        text("to", m.rules_newExtension(), rule.to),
      );
      break;
    case "numbering":
      fields.push(
        number("start", m.rules_numberStart(), rule.start),
        number("padding", m.rules_padding(), rule.padding),
        number("step", m.rules_step(), rule.step),
        text("separator", m.rules_separator(), rule.separator),
        select("position", m.rules_position(), rule.position ?? "start", ends),
        select("sort", m.rules_order(), rule.sort ?? "list", sorts),
      );
      break;
    case "pad":
      fields.push(number("digits", m.rules_digits(), rule.digits));
      break;
    case "metadata":
      fields.push(
        text("template", m.rules_template(), rule.template),
        select("position", m.rules_position(), rule.position ?? "replace", [["replace", m.rules_replaceName()], ...ends]),
        ...(rule.position && rule.position !== "replace" ? [text("separator", m.rules_separator(), rule.separator ?? " ")] : []),
      );
      hints.push(m.rules_metadataHint());
      break;
    case "date":
      fields.push(
        text("format", m.rules_format(), rule.format),
        text("separator", m.rules_separator(), rule.separator),
        select("position", m.rules_position(), rule.position ?? "start", ends),
      );
      break;
    case "list":
      fields.push(
        wrap("names", m.rules_names(), "flex-[1_1_100%]", (id) => (
          <textarea
            id={id}
            rows={5}
            spellCheck={false}
            className={cx(inputClass, "h-auto w-full py-2 font-mono text-sm")}
            value={rule.names.join("\n")}
            onChange={(e) => set({ names: e.target.value.split("\n") })}
          />
        )),
        select("sort", m.rules_order(), rule.sort ?? "list", sorts),
      );
      hints.push(m.rules_namesHint({ n: rule.names.filter((n) => n.trim()).length }));
      break;
  }
  if (rule.type !== "extension")
    hidden.push(
      <div key="target" className="flex min-h-11 items-center">
        {select("target", m.rules_appliesTo(), rule.target ?? "name", [
          ["name", m.rules_targetName()],
          ["extension", m.rules_targetExtension()],
          ["full", m.rules_targetFull()],
        ])}
      </div>,
    );
  // What differs from the usual is never out of sight
  const set_ = rule.target !== undefined && rule.target !== "name";
  const open = more || set_ || (rule.type === "replace" && (rule.caseSensitive || rule.all === false));

  const pattern = patternOf(rule);
  const addBlock = (block: string) => {
    const key = rule.type === "cutAfter" ? "pattern" : "find";
    const input = field.current;
    const value = pattern ?? "";
    const at = input?.selectionStart ?? value.length;
    set({ [key]: value.slice(0, at) + block + value.slice(input?.selectionEnd ?? at) });
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(at + block.length, at + block.length);
    });
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        {select(
          "type",
          m.rules_what(),
          rule.type,
          Object.keys(NEW_STEPS).map((t) => [t, pickMsg(msgGroup.rules_types, t)!]),
          (v) => replaceWith({ ...NEW_STEPS[v as Rule["type"]], id: rule.id, enabled: rule.enabled } as Rule),
        )}
        {fields}
      </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
        {checks}
        {hidden.length > 0 && (
          <LinkButton aria-expanded={open} onClick={() => setMore(!open)} disabled={set_}>
            {open ? m.rules_less() : m.rules_more()}
          </LinkButton>
        )}
      </div>
      {open && <div className="flex flex-wrap items-center gap-x-6 gap-y-2">{hidden}</div>}
      {hints.map((hint) => (
        <p key={hint} className="m-0 text-xs text-dim">
          {hint}
        </p>
      ))}
      {pattern !== undefined && (
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-wrap gap-1.5">
            {BLOCKS.map(([name, block, ink]) => (
              <button
                key={block}
                type="button"
                title={block}
                onClick={() => addBlock(block)}
                className={cx(
                  "min-h-8 cursor-pointer rounded-lg border border-btn-line bg-panel-2 px-2.5 text-xs font-medium hover:border-line-hover pointer-coarse:min-h-11",
                  ink,
                )}
              >
                {name()}
              </button>
            ))}
          </div>
          <ul aria-label={m.regex_explanation()} className="m-0 list-none p-0 text-[13px]">
            {explainPattern(pattern).map((part, i) => (
              <li key={i} className="flex gap-3.5 py-0.5">
                <span className={cx("w-20 flex-none font-mono [overflow-wrap:anywhere]", INK[part.kind])}>{part.raw}</span>
                <span className="min-w-0 text-soft">{meaning(part)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
