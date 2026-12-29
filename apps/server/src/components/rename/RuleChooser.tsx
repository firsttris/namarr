import { needsMetadata, type Rule } from "@namarr/core/rules";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { getFileFacts } from "~/functions/rename.functions";
import { type NamedRule, sameSteps, withIds } from "~/lib/rule-list";
import * as m from "~/paraglide/messages";
import { useRuleRuns } from "../rules/preview";
import { RuleList } from "../rules/RuleList";
import { useRules } from "../rules/useRules";

/** The rule fold-out of the rename page: take one, switch it off, open it or write an own one. */
export function RuleChooser({ jobId, rules, onChoose }: { jobId: number; rules: Rule[]; onChoose: (rules: Rule[], id: string) => void }) {
  const navigate = useNavigate();
  const { list } = useRules();
  const meta = list.some((r) => needsMetadata(r.steps));
  // The first file: what each rule would make of it
  const first = useQuery({
    queryKey: ["firstFile", jobId, meta],
    queryFn: () => getFileFacts({ data: { jobId, limit: 1, meta: meta || undefined } }),
    gcTime: 0,
  });
  const chosen = list.find((r) => sameSteps(r.steps, rules))?.id;
  const jobs = useMemo(() => {
    const sample = first.data?.[0];
    return sample ? list.map((r) => ({ key: r.id, samples: [sample], steps: r.steps })) : [];
  }, [first.data, list]);
  const runs = useRuleRuns(jobs);
  const preview = (rule: NamedRule) => {
    const run = runs.get(rule.id);
    if (!run) return "";
    if (run.slow) return m.rules_tooSlow();
    if (!run.names) return m.rules_patternUnfinished();
    return run.names.at(-1)![0] === run.names[0]![0] ? m.rules_nothingHere() : `→ ${run.names.at(-1)![0]}`;
  };
  return (
    <RuleList
      list={list}
      preview={preview}
      chosen={chosen}
      onChoose={(rule) => (chosen === rule.id ? onChoose([], "") : onChoose(withIds(rule.steps), rule.id))}
      onOpen={(rule) => void navigate({ to: "/formats/rule", search: { id: rule.id, job: jobId } })}
      onNew={() => void navigate({ to: "/formats/rule", search: { job: jobId } })}
    />
  );
}
