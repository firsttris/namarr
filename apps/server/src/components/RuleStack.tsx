import { describeRule, previewRules, type Rule, RuleError } from "@namarr/core/rules";
import { type KeyboardEvent, type ReactNode, useMemo, useRef, useState } from "react";
import { pickMsg, useLocalize } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import * as m from "~/paraglide/messages";
import { ChevronIcon, GripIcon, PlusIcon, XIcon } from "./icons";
import { cx, inputClass, Select } from "./ui";

const NEW_RULES: Record<Rule["type"], Rule> = {
  replace: { type: "replace", find: ":", replace: " -" },
  insert: { type: "insert", text: "", position: "start" },
  remove: { type: "remove", from: 0, count: 1 },
  case: { type: "case", mode: "title" },
  separators: { type: "separators", separator: " " },
  numbering: { type: "numbering", start: 1, step: 1, padding: 2, position: "start", separator: " - " },
  date: { type: "date", format: "YYYY-MM-DD", position: "start", separator: " " },
  extension: { type: "extension", case: "lower" },
  transliterate: { type: "transliterate" },
  cutAfter: { type: "cutAfter", pattern: "" },
  pad: { type: "pad", digits: 2 },
  cleanup: { type: "cleanup", brackets: true, spaces: true },
  strip: { type: "strip", symbols: true },
  rearrange: { type: "rearrange", delimiter: " - ", pattern: "$2 - $1" },
  list: { type: "list", names: [] },
  metadata: { type: "metadata", template: "{date:YYYY-MM-DD HH-mm-ss}", position: "replace" },
};

/** Example data for the per-rule preview of metadata rules (the real values come from the files). */
const SAMPLE_META = {
  taken: new Date(2024, 6, 14, 18, 3, 22),
  tags: {
    artist: "Artist",
    album_artist: "Artist",
    title: "Title",
    album: "Album",
    track: "3/12",
    disc: "1",
    date: "2024",
    genre: "Genre",
  },
};

/** File format for sharing rule stacks: YAML, without the UI's ids. */
async function exportRules(rules: Rule[]): Promise<string> {
  // Loaded on use: YAML and zod are bigger than the rest of the page
  const { stringify: toYaml } = await import("yaml");
  return toYaml({ namarr: "rules/1", rules: rules.map(({ id: _, ...rule }) => rule) });
}

/** Accepts the export format or a bare list; YAML is a superset of JSON, so JSON works too. */
async function importRules(text: string): Promise<Rule[]> {
  const [{ parse: parseYaml }, { rulesSchema }] = await Promise.all([import("yaml"), import("~/lib/schemas")]);
  const data = parseYaml(text) as unknown;
  const list = Array.isArray(data) ? data : (data as { rules?: unknown })?.rules;
  const parsed = rulesSchema.safeParse(list);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "invalid");
  return (parsed.data as Rule[]).map((rule) => ({ ...rule, id: crypto.randomUUID() }));
}

type Props = {
  rules: Rule[];
  onChange: (rules: Rule[]) => void;
  /** The selected file's name before the rules, for the per-rule preview. */
  sample?: string;
  title?: string;
  note?: string;
  /** Below the heading: loading and saving rule sets. */
  children?: ReactNode;
  /** Shown instead of "no rules" while the stack is empty (the presets). */
  empty?: ReactNode;
};

/** Ordered rule stack: reorder by drag, by the up/down buttons or Alt+arrow keys; toggle, edit inline, preview per rule. */
export function RuleStack({ rules, onChange, sample, title, note, children, empty }: Props) {
  const localize = useLocalize();
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  /** The rule just removed, for the undo link next to the list. */
  const [removed, setRemoved] = useState<{ rule: Rule; index: number } | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const download = async () => {
    const url = URL.createObjectURL(new Blob([await exportRules(rules)], { type: "application/yaml" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "namarr-rules.yaml" });
    a.click();
    URL.revokeObjectURL(url);
  };
  const upload = async (f: File | undefined) => {
    if (!f) return;
    try {
      onChange(await importRules(await f.text()));
      setImportError(null);
    } catch (e) {
      setImportError(m.rules_importError({ error: (e as Error).message }));
    }
  };

  const steps = useMemo(() => {
    if (!sample) return null;
    try {
      const entry = { path: sample.split("/").at(-1)!, mtime: new Date(), meta: SAMPLE_META };
      return { names: previewRules([entry], rules).map((s) => s[0]!), error: null };
    } catch (e) {
      return { names: null, error: e instanceof RuleError ? e : null };
    }
  }, [rules, sample]);

  const update = (i: number, patch: Partial<Rule>) => onChange(rules.map((r, k) => (k === i ? ({ ...r, ...patch } as Rule) : r)));
  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= rules.length) return;
    const next = [...rules];
    const [r] = next.splice(from, 1);
    next.splice(to, 0, r!);
    onChange(next);
    if (open === from) setOpen(to);
  };
  /** Alt+↑/↓ on a rule moves it, and keeps the focus on the moved rule. */
  const moveByKey = (e: KeyboardEvent<HTMLElement>, i: number) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const to = e.key === "ArrowUp" ? i - 1 : i + 1;
    move(i, to);
    requestAnimationFrame(() => document.getElementById(`rule-name-${to}`)?.focus());
  };
  const remove = (i: number) => {
    setRemoved({ rule: rules[i]!, index: i });
    onChange(rules.filter((_, k) => k !== i));
    if (open === i) setOpen(null);
  };

  return (
    <section aria-labelledby="rules-h" className="flex flex-col gap-2.5 rounded-[14px] border border-line bg-panel p-4">
      <div className="flex items-center gap-2">
        <h2 id="rules-h" className="m-0 flex-grow text-[15px] font-semibold">
          {title ?? m.workbench_rulesAfter()}
        </h2>
        <button
          type="button"
          aria-label={m.rules_add()}
          aria-expanded={adding}
          onClick={() => setAdding((a) => !a)}
          className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-btn-line bg-panel-2 text-ink hover:border-line-hover hover:bg-btn-hover pointer-coarse:h-11 pointer-coarse:w-11"
        >
          <PlusIcon size={14} />
        </button>
      </div>
      {adding && (
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(NEW_RULES).map(([type, rule]) => (
            <button
              key={type}
              type="button"
              onClick={() => {
                onChange([...rules, { ...rule, id: crypto.randomUUID() } as Rule]);
                setOpen(rules.length);
                setAdding(false);
              }}
              className="min-h-6 cursor-pointer rounded-md border-0 bg-chip px-2 py-1 text-xs text-chip-ink hover:bg-hover hover:text-strong"
            >
              {pickMsg(msgGroup.rules_types, type)}
            </button>
          ))}
        </div>
      )}
      {children}
      {rules.length === 0 && (empty ?? <div className="text-xs text-faint">{m.rules_none()}</div>)}
      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {rules.map((rule, i) => (
          <li
            key={rule.id ?? i}
            draggable
            onDragStart={() => setDrag(i)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => {
              if (drag !== null) move(drag, i);
              setDrag(null);
            }}
            className={cx("flex flex-col gap-2 rounded-lg border border-line-2 bg-panel-2 px-3 py-2.5", drag === i && "opacity-50")}
          >
            <div className="flex items-center gap-2">
              <span className="cursor-grab text-faint" title={m.rules_drag()} aria-hidden="true">
                <GripIcon />
              </span>
              <span className="font-mono text-[11px] text-faint">{i + 1}</span>
              <button
                id={`rule-name-${i}`}
                type="button"
                onClick={() => setOpen(open === i ? null : i)}
                onKeyDown={(e) => moveByKey(e, i)}
                aria-expanded={open === i}
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                className={cx(
                  "min-h-6 min-w-0 flex-grow cursor-pointer border-0 bg-transparent p-0 text-left text-[13px] text-ink",
                  rule.enabled === false && "text-faint line-through",
                )}
              >
                {localize(describeRule(rule))}
              </button>
              <input
                type="checkbox"
                checked={rule.enabled !== false}
                onChange={(e) => update(i, { enabled: e.target.checked })}
                aria-label={m.rules_active({ n: i + 1 })}
              />
              <button
                type="button"
                aria-label={m.rules_moveUp({ n: i + 1 })}
                title={m.rules_moveUp({ n: i + 1 })}
                disabled={i === 0}
                onClick={() => move(i, i - 1)}
                className={iconButton}
              >
                <ChevronIcon direction="up" />
              </button>
              <button
                type="button"
                aria-label={m.rules_moveDown({ n: i + 1 })}
                title={m.rules_moveDown({ n: i + 1 })}
                disabled={i === rules.length - 1}
                onClick={() => move(i, i + 1)}
                className={iconButton}
              >
                <ChevronIcon direction="down" />
              </button>
              <button type="button" aria-label={m.rules_remove({ n: i + 1 })} onClick={() => remove(i)} className={iconButton}>
                <XIcon />
              </button>
            </div>
            {open === i && <RuleEditor rule={rule} index={i} onChange={(patch) => update(i, patch)} />}
            {steps?.names && (
              <div className="truncate font-mono text-[11px] text-muted" title={steps.names[i + 1]}>
                → {steps.names[i + 1]}
              </div>
            )}
            {steps?.error?.ruleIndex === i && <div className="text-[11px] text-danger">{localize(steps.error.message)}</div>}
          </li>
        ))}
      </ol>
      {removed && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 text-xs text-muted">
          {m.rules_removed({ rule: localize(describeRule(removed.rule)) })}
          <button
            type="button"
            onClick={() => {
              const next = [...rules];
              next.splice(Math.min(removed.index, next.length), 0, removed.rule);
              onChange(next);
              setRemoved(null);
            }}
            className="min-h-6 cursor-pointer border-0 bg-transparent p-0 text-accent underline underline-offset-2 hover:text-accent-soft"
          >
            {m.common_undo()}
          </button>
        </div>
      )}
      <div className="text-xs text-muted">{note ?? m.workbench_rulesAfterNote()}</div>
      <div className="flex gap-3 text-xs">
        <button
          type="button"
          onClick={download}
          disabled={!rules.length}
          className="min-h-6 cursor-pointer border-0 bg-transparent p-0 text-accent hover:text-accent-soft disabled:cursor-default disabled:text-faint pointer-coarse:min-h-11"
        >
          {m.rules_exportRules()}
        </button>
        <button
          type="button"
          onClick={() => file.current?.click()}
          className="min-h-6 cursor-pointer border-0 bg-transparent p-0 text-accent hover:text-accent-soft pointer-coarse:min-h-11"
        >
          {m.rules_importRules()}
        </button>
        <input
          ref={file}
          type="file"
          accept=".yaml,.yml,.json"
          aria-label={m.rules_importRules()}
          className="hidden"
          onChange={(e) => {
            void upload(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
      {importError && (
        <div role="alert" className="text-[11px] text-danger">
          {importError}
        </div>
      )}
    </section>
  );
}

function Row({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="w-24 flex-shrink-0 text-xs text-muted">
        {label}
      </label>
      {children}
    </div>
  );
}

const small = cx(inputClass, "h-8 min-w-0 flex-grow font-mono text-xs");

const iconButton =
  "flex h-6 w-6 flex-shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted hover:bg-hover hover:text-strong disabled:cursor-default disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:w-11";

function RuleEditor({ rule, index, onChange }: { rule: Rule; index: number; onChange: (patch: Partial<Rule>) => void }) {
  const id = (f: string) => `rule-${index}-${f}`;
  const target = (
    <Row label={m.rules_appliesTo()} id={id("target")}>
      <Select
        id={id("target")}
        className="h-8 text-xs"
        value={rule.target ?? "name"}
        onChange={(e) => onChange({ target: e.target.value as Rule["target"] })}
      >
        <option value="name">{m.rules_targetName()}</option>
        <option value="extension">{m.rules_targetExtension()}</option>
        <option value="full">{m.rules_targetFull()}</option>
      </Select>
    </Row>
  );
  const position = (value: string | number | undefined) => (
    <Row label={m.rules_position()} id={id("pos")}>
      <Select
        id={id("pos")}
        className="h-8 text-xs"
        value={String(value ?? "start")}
        onChange={(e) => onChange({ position: e.target.value as "start" } as Partial<Rule>)}
      >
        <option value="start">{m.rules_start()}</option>
        <option value="end">{m.rules_end()}</option>
      </Select>
    </Row>
  );
  const text = (label: string, field: string, value: string | undefined) => (
    <Row label={label} id={id(field)}>
      <input
        id={id(field)}
        className={small}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        value={value ?? ""}
        onChange={(e) => onChange({ [field]: e.target.value } as Partial<Rule>)}
      />
    </Row>
  );
  const number = (label: string, field: string, value: number | undefined) => (
    <Row label={label} id={id(field)}>
      <input
        id={id(field)}
        type="number"
        className={small}
        value={value ?? 0}
        onChange={(e) => onChange({ [field]: Number(e.target.value) } as Partial<Rule>)}
      />
    </Row>
  );
  const check = (label: string, field: string, value: boolean | undefined) => (
    <label className="flex items-center gap-2 text-xs text-soft">
      <input
        type="checkbox"
        checked={Boolean(value)}
        onChange={(e) => onChange({ [field]: e.target.checked } as Partial<Rule>)}
        className="h-4 w-4"
      />
      {label}
    </label>
  );

  return (
    <div className="flex flex-col gap-2 border-t border-line-2 pt-2">
      {rule.type === "replace" && (
        <>
          {text(m.rules_find(), "find", rule.find)}
          {text(m.rules_replace(), "replace", rule.replace)}
          <div className="flex gap-4">
            {check(m.rules_regex(), "regex", rule.regex)}
            {check(m.rules_caseSensitive(), "caseSensitive", rule.caseSensitive)}
          </div>
        </>
      )}
      {rule.type === "insert" && (
        <>
          {text(m.rules_text(), "text", rule.text)}
          {position(rule.position)}
        </>
      )}
      {rule.type === "remove" && (
        <>
          {number(m.rules_from(), "from", rule.from)}
          {number(m.rules_count(), "count", rule.count)}
          {check(m.rules_fromEnd(), "fromEnd", rule.fromEnd)}
        </>
      )}
      {rule.type === "case" && (
        <Row label={m.rules_mode()} id={id("mode")}>
          <Select
            id={id("mode")}
            className="h-8 text-xs"
            value={rule.mode}
            onChange={(e) => onChange({ mode: e.target.value as "title" } as Partial<Rule>)}
          >
            <option value="title">{m.rules_caseTitle()}</option>
            <option value="sentence">{m.rules_caseSentence()}</option>
            <option value="lower">{m.rules_caseLower()}</option>
            <option value="upper">{m.rules_caseUpper()}</option>
          </Select>
        </Row>
      )}
      {rule.type === "separators" && text(m.rules_separator(), "separator", rule.separator)}
      {rule.type === "numbering" && (
        <>
          {number(m.rules_numberStart(), "start", rule.start)}
          {number(m.rules_step(), "step", rule.step)}
          {number(m.rules_padding(), "padding", rule.padding)}
          {text(m.rules_separator(), "separator", rule.separator)}
          {position(rule.position)}
          <Row label={m.rules_order()} id={id("sort")}>
            <Select
              id={id("sort")}
              className="h-8 text-xs"
              value={rule.sort ?? "list"}
              onChange={(e) => onChange({ sort: e.target.value as "name" } as Partial<Rule>)}
            >
              <option value="list">{m.rules_orderList()}</option>
              <option value="name">{m.rules_orderName()}</option>
            </Select>
          </Row>
        </>
      )}
      {rule.type === "date" && (
        <>
          {text(m.rules_format(), "format", rule.format)}
          {text(m.rules_separator(), "separator", rule.separator)}
          {position(rule.position)}
        </>
      )}
      {rule.type === "extension" && (
        <>
          {text(m.rules_newExtension(), "to", rule.to)}
          <Row label={m.rules_types_case()!} id={id("case")}>
            <Select
              id={id("case")}
              className="h-8 text-xs"
              value={rule.case ?? ""}
              onChange={(e) => onChange({ case: (e.target.value || undefined) as "lower" } as Partial<Rule>)}
            >
              <option value="">{m.rules_unchanged()}</option>
              <option value="lower">{m.rules_caseLower()}</option>
              <option value="upper">{m.rules_caseUpper()}</option>
            </Select>
          </Row>
        </>
      )}
      {rule.type === "transliterate" && check(m.rules_stripDiacritics(), "stripDiacritics", rule.stripDiacritics !== false)}
      {rule.type === "cutAfter" && (
        <>
          {text(m.rules_pattern(), "pattern", rule.pattern)}
          <div className="flex gap-4">
            {check(m.rules_regex(), "regex", rule.regex)}
            {check(m.rules_keepMatch(), "keepMatch", rule.keepMatch)}
          </div>
        </>
      )}
      {rule.type === "pad" && number(m.rules_digits(), "digits", rule.digits)}
      {rule.type === "cleanup" && (
        <>
          {check(m.rules_brackets(), "brackets", rule.brackets !== false)}
          {check(m.rules_dotsToSpaces(), "separators", rule.separators)}
          {check(m.rules_tidySpaces(), "spaces", rule.spaces !== false)}
        </>
      )}
      {rule.type === "strip" && (
        <>
          <div className="flex gap-4">
            {check(m.rules_stripDigits(), "digits", rule.digits)}
            {check(m.rules_stripSymbols(), "symbols", rule.symbols)}
          </div>
          {text(m.rules_stripChars(), "chars", rule.chars)}
        </>
      )}
      {rule.type === "rearrange" && (
        <>
          {text(m.rules_delimiter(), "delimiter", rule.delimiter)}
          {text(m.rules_pattern(), "pattern", rule.pattern)}
          <div className="text-[11px] text-faint">{m.rules_rearrangeHint()}</div>
        </>
      )}
      {rule.type === "list" && (
        <>
          <label htmlFor={id("names")} className="text-xs text-muted">
            {m.rules_names()}
          </label>
          <textarea
            id={id("names")}
            rows={5}
            spellCheck={false}
            className={cx(inputClass, "h-auto py-2 font-mono text-xs")}
            value={rule.names.join("\n")}
            onChange={(e) => onChange({ names: e.target.value.split("\n") } as Partial<Rule>)}
          />
          <div className="text-[11px] text-faint">{m.rules_namesHint({ n: rule.names.filter((n) => n.trim()).length })}</div>
          <Row label={m.rules_order()} id={id("sort")}>
            <Select
              id={id("sort")}
              className="h-8 text-xs"
              value={rule.sort ?? "list"}
              onChange={(e) => onChange({ sort: e.target.value as "name" } as Partial<Rule>)}
            >
              <option value="list">{m.rules_orderList()}</option>
              <option value="name">{m.rules_orderName()}</option>
            </Select>
          </Row>
        </>
      )}
      {rule.type === "metadata" && (
        <>
          {text(m.rules_template(), "template", rule.template)}
          <div className="text-[11px] text-faint">{m.rules_metadataHint()}</div>
          <Row label={m.rules_position()} id={id("pos")}>
            <Select
              id={id("pos")}
              className="h-8 text-xs"
              value={rule.position ?? "replace"}
              onChange={(e) => onChange({ position: e.target.value as "replace" } as Partial<Rule>)}
            >
              <option value="replace">{m.rules_replaceName()}</option>
              <option value="start">{m.rules_start()}</option>
              <option value="end">{m.rules_end()}</option>
            </Select>
          </Row>
          {rule.position && rule.position !== "replace" && text(m.rules_separator(), "separator", rule.separator ?? " ")}
        </>
      )}
      {rule.type !== "extension" && target}
    </div>
  );
}
