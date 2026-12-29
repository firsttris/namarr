import { msg } from "@namarr/core/i18n";
import { isRunawayPattern, type Rule } from "@namarr/core/rules";
import { findRuleSet, type Settings, type WatchFolder } from "@namarr/db";

const patternOf = (r: Rule) => (r.type === "replace" && r.regex ? r.find : r.type === "cutAfter" && r.regex ? r.pattern : "");

/** The sentence for a rule that cannot run: which one, which step, and why. */
export const ruleError = (rule: string, step: number, why: string) => msg("jobs_error_rule", { rule, step, why });

/** What keeps the rule of a watch folder from running at all, said at the folder before a download waits on it. */
export function ruleProblem(settings: Settings, folder: Pick<WatchFolder, "options">): string | undefined {
  const set = findRuleSet(settings, folder.options.ruleSet);
  const step = set?.rules.findIndex((r) => r.enabled !== false && isRunawayPattern(patternOf(r))) ?? -1;
  return set && step >= 0 ? ruleError(set.name, step + 1, msg("rules_error_slowRegex")) : undefined;
}
