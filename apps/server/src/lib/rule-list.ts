import type { Rule } from "@namarr/core/rules";
import type { RuleSet } from "@namarr/db/types";
import * as m from "~/paraglide/messages";

/**
 * The rules namarr knows: the built-in ones and the saved ones. In the data both are lists of rules ("rule sets"),
 * on screen each is one "Regel" with its steps.
 */
export type NamedRule = { id: string; name: string; steps: Rule[]; own: boolean };

const BUILTIN: { id: string; name: () => string; steps: Rule[] }[] = [
  {
    id: "tidy",
    name: m.rules_preset_tidy,
    steps: [
      { type: "cleanup", brackets: true, separators: true, spaces: true },
      { type: "case", mode: "title" },
      { type: "extension", case: "lower" },
    ],
  },
  {
    id: "photos",
    name: m.rules_preset_photos,
    steps: [
      { type: "metadata", template: "{date:YYYY-MM-DD HH-mm-ss}", position: "replace" },
      { type: "extension", case: "lower" },
    ],
  },
  {
    id: "music",
    name: m.rules_preset_music,
    steps: [{ type: "metadata", template: "{artist}/{album}/{track} {title}", position: "replace" }],
  },
  {
    id: "numbering",
    name: m.rules_preset_numbering,
    steps: [{ type: "numbering", start: 1, step: 1, padding: 2, position: "start", separator: " - ", sort: "name" }],
  },
  {
    id: "web",
    name: m.rules_preset_web,
    steps: [
      { type: "transliterate", stripDiacritics: true },
      { type: "case", mode: "lower" },
      { type: "separators", separator: "-" },
      { type: "extension", case: "lower" },
    ],
  },
];

export const builtinRules = (): NamedRule[] => BUILTIN.map((r) => ({ id: r.id, name: r.name(), steps: r.steps, own: false }));

/** Own ones first, by name, then the built-in ones. */
export const allRules = (saved: RuleSet[]): NamedRule[] => [
  ...[...saved].sort((a, b) => a.name.localeCompare(b.name)).map((r) => ({ id: r.id, name: r.name, steps: r.rules, own: true })),
  ...builtinRules(),
];

/** Copies of the steps with fresh ids: the editor keys and moves them by these. */
export const withIds = (rules: Rule[]): Rule[] => rules.map((r) => ({ ...r, id: crypto.randomUUID() }));
export const withoutIds = (rules: Rule[]): Rule[] => rules.map(({ id: _, ...r }) => r as Rule);

/** Key order aside: the server returns steps in the order of its schema, the editor keeps its own. */
const canonical = (rules: Rule[]) =>
  JSON.stringify(withoutIds(rules).map((r) => Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)))));
export const sameSteps = (a: Rule[], b: Rule[]) => canonical(a) === canonical(b);

/**
 * What is wrong with a name for a rule that is saved: a built-in one has it, or a saved one that is not this one.
 * Never overwritten without asking.
 */
export function nameClash(name: string, saved: RuleSet[], own?: string): { builtin: true } | { replaces: RuleSet } | undefined {
  const same = (other: string) => other.trim().localeCompare(name.trim(), undefined, { sensitivity: "accent" }) === 0;
  if (builtinRules().some((r) => same(r.name))) return { builtin: true };
  const replaces = saved.find((r) => r.id !== own && same(r.name));
  return replaces ? { replaces } : undefined;
}
