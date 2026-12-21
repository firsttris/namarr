// Named rule sets: a rule stack kept for later, like an own naming format. Pure: safe to import from browser code.
import type { Rule } from "@namarr/core/rules";

/** A rule stack under a name, for the workbench and for watch folders (rules after the match). */
export type RuleSet = { id: string; name: string; rules: Rule[] };

export const newRuleSetId = () => `r-${Math.random().toString(36).slice(2, 10)}`;

/** The set with this id; undefined for none or one that was deleted. */
export const findRuleSet = (s: { ruleSets: RuleSet[] }, id: string | undefined): RuleSet | undefined =>
  id ? s.ruleSets.find((r) => r.id === id) : undefined;
