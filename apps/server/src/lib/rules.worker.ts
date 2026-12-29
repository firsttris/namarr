import { previewRules, type Rule, type RuleEntry, RuleError } from "@namarr/core/rules";

/** Runs the rules away from the page: a search pattern that never ends can be stopped here (`useRuleRuns`). */
export type RuleJob = { key: string; entries: RuleEntry[]; steps: Rule[] };
export type RuleAnswer = { key: string } & ({ names: string[][] } | { error: { message: string; ruleIndex: number } });

const worker = self as unknown as { onmessage: (e: { data: RuleJob[] }) => void; postMessage: (m: unknown) => void };

worker.onmessage = ({ data }) => {
  for (const { key, entries, steps } of data) {
    try {
      worker.postMessage({ key, names: previewRules(entries, steps) });
    } catch (e) {
      if (!(e instanceof RuleError)) throw e;
      worker.postMessage({ key, error: { message: e.message, ruleIndex: e.ruleIndex } });
    }
  }
};
// Loaded: from now on the time counts
worker.postMessage({ ready: true });
