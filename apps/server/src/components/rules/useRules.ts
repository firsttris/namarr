import type { RuleSet } from "@namarr/db/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getSettingsFn, saveRuleSets } from "~/functions/library.functions";
import { allRules, withoutIds } from "~/lib/rule-list";

/** The saved rules, all of them with the built-in ones, and saving the list. */
export function useRules() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => getSettingsFn() });
  const saved = settings.data?.ruleSets ?? [];
  const save = useMutation({
    mutationFn: (ruleSets: RuleSet[]) => saveRuleSets({ data: { ruleSets: ruleSets.map((r) => ({ ...r, rules: withoutIds(r.rules) })) } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings"] }),
  });
  return { saved, list: allRules(saved), loaded: settings.data !== undefined, save };
}
