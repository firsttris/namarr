import { describeRule, type Rule } from "@namarr/core/rules";
import { newRuleSetId, type RuleSet } from "@namarr/db/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { getSettingsFn, saveRuleSets } from "~/functions/library.functions";
import { useLocalize } from "~/lib/i18n";
import * as m from "~/paraglide/messages";
import { useConfirm } from "./ConfirmDialog";
import { Button, ErrorNote, Select } from "./ui";

/** Ready-made rule stacks for the empty rule stack: one click, then adjust. */
export const RULE_PRESETS: { id: string; label: () => string; hint: () => string; rules: Rule[] }[] = [
  {
    id: "tidy",
    label: m.rules_preset_tidy,
    hint: m.rules_preset_tidyHint,
    rules: [
      { type: "cleanup", brackets: true, separators: true, spaces: true },
      { type: "case", mode: "title" },
      { type: "extension", case: "lower" },
    ],
  },
  {
    id: "photos",
    label: m.rules_preset_photos,
    hint: m.rules_preset_photosHint,
    rules: [
      { type: "metadata", template: "{date:YYYY-MM-DD HH-mm-ss}", position: "replace" },
      { type: "extension", case: "lower" },
    ],
  },
  {
    id: "music",
    label: m.rules_preset_music,
    hint: m.rules_preset_musicHint,
    rules: [{ type: "metadata", template: "{artist}/{album}/{track} {title}", position: "replace" }],
  },
  {
    id: "numbering",
    label: m.rules_preset_numbering,
    hint: m.rules_preset_numberingHint,
    rules: [{ type: "numbering", start: 1, step: 1, padding: 2, position: "start", separator: " - ", sort: "name" }],
  },
  {
    id: "web",
    label: m.rules_preset_web,
    hint: m.rules_preset_webHint,
    rules: [
      { type: "transliterate", stripDiacritics: true },
      { type: "case", mode: "lower" },
      { type: "separators", separator: "-" },
      { type: "extension", case: "lower" },
    ],
  },
];

/** Copies of the rules with fresh ids: the rule stack keys and moves rules by them. */
const withIds = (rules: Rule[]): Rule[] => rules.map((r) => ({ ...r, id: crypto.randomUUID() }));
const withoutIds = (rules: Rule[]) => rules.map(({ id: _, ...r }) => r);
/** Key order aside: the server returns rules in the order of its schema, the stack keeps its own. */
const canonical = (rules: Rule[]) =>
  JSON.stringify(withoutIds(rules).map((r) => Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)))));
const sameRules = (a: Rule[], b: Rule[]) => canonical(a) === canonical(b);

/** Shown in place of "no rules": the presets, each with what it does. */
export function RulePresets({ onPick }: { onPick: (rules: Rule[]) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-xs text-muted">{m.rules_preset_intro()}</div>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {RULE_PRESETS.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => onPick(withIds(p.rules))}
              className="flex w-full cursor-pointer flex-col items-start gap-0.5 rounded-lg border border-line-2 bg-panel-2 px-3 py-2 text-left hover:border-line-hover hover:bg-hover"
            >
              <span className="text-[13px] font-semibold text-ink">{p.label()}</span>
              <span className="text-xs text-muted">{p.hint()}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function useRuleSets() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => getSettingsFn() });
  const list = settings.data?.ruleSets ?? [];
  const save = useMutation({
    mutationFn: (ruleSets: RuleSet[]) => saveRuleSets({ data: { ruleSets: ruleSets.map((r) => ({ ...r, rules: withoutIds(r.rules) })) } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings"] }),
  });
  return { list: [...list].sort((a, b) => a.name.localeCompare(b.name)), save };
}

/** Above the rule stack: load a saved set, save the stack as a new one or over the loaded one. */
export function RuleSetBar({ rules, onLoad }: { rules: Rule[]; onLoad: (rules: Rule[]) => void }) {
  const { list, save } = useRuleSets();
  const [current, setCurrent] = useState<string>("");
  const [ask, confirmDialog] = useConfirm();
  const loaded = list.find((r) => r.id === current);
  const changed = loaded ? !sameRules(loaded.rules, rules) : false;

  const saveAs = async () => {
    const name = await ask({ title: m.ruleSets_saveAs(), input: { label: m.ruleSets_name() }, confirm: m.common_save() });
    if (!name?.trim()) return;
    const set = { id: newRuleSetId(), name: name.trim(), rules };
    save.mutate([...list, set], { onSuccess: () => setCurrent(set.id) });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label={m.ruleSets_load()}
          className="min-w-0 flex-grow basis-32"
          value={current}
          onChange={(e) => {
            const set = list.find((r) => r.id === e.target.value);
            setCurrent(e.target.value);
            if (set) onLoad(withIds(set.rules));
          }}
        >
          <option value="">{list.length ? m.ruleSets_load() : m.ruleSets_noneYet()}</option>
          {list.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
        {loaded && (
          <Button
            size="sm"
            disabled={!changed || save.isPending}
            onClick={() => save.mutate(list.map((r) => (r.id === loaded.id ? { ...r, rules } : r)))}
          >
            {m.common_save()}
          </Button>
        )}
        <Button size="sm" disabled={!rules.length || save.isPending} onClick={saveAs}>
          {m.ruleSets_saveAs()}
        </Button>
      </div>
      <ErrorNote error={save.error} />
      {confirmDialog}
    </div>
  );
}

/** The saved rule sets on the formats page: what each does, rename and delete. They are edited in the workbench. */
export function RuleSetList() {
  const localize = useLocalize();
  const { list, save } = useRuleSets();
  const [ask, confirmDialog] = useConfirm();

  const rename = async (set: RuleSet) => {
    const name = await ask({
      title: m.ruleSets_rename(),
      input: { label: m.ruleSets_name(), initial: set.name },
      confirm: m.common_save(),
    });
    if (name?.trim()) save.mutate(list.map((r) => (r.id === set.id ? { ...r, name: name.trim() } : r)));
  };
  const remove = async (set: RuleSet) => {
    const ok = await ask({ title: m.ruleSets_deleteTitle({ name: set.name }), body: m.ruleSets_deleteBody(), confirm: m.formats_delete() });
    if (ok !== null) save.mutate(list.filter((r) => r.id !== set.id));
  };

  return (
    <div className="flex flex-col gap-2 px-3 pb-2">
      {list.length === 0 && <p className="m-0 text-xs text-muted">{m.ruleSets_empty()}</p>}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {list.map((set) => (
          <li key={set.id} className="flex flex-col gap-1.5 rounded-lg border border-line-2 bg-panel-2 px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex-grow text-sm font-semibold">{set.name}</span>
              <Button size="sm" variant="ghost" onClick={() => rename(set)}>
                {m.ruleSets_rename()}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => remove(set)}>
                {m.formats_delete()}
              </Button>
            </div>
            <div className="text-xs text-muted">{set.rules.map((r) => localize(describeRule(r))).join(" · ") || m.rules_none()}</div>
          </li>
        ))}
      </ul>
      <ErrorNote error={save.error} />
      {confirmDialog}
    </div>
  );
}
