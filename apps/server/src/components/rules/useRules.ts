import type { RuleSet } from "@namarr/db/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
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
  // The same list until the saved rules change: previews are computed from it
  const ruleSets = settings.data?.ruleSets;
  const list = useMemo(() => allRules(ruleSets ?? []), [ruleSets]);
  return { saved, list, loaded: settings.data !== undefined, save };
}
