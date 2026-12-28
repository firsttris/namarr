import { useMutation, useQueryClient } from "@tanstack/react-query";
import { chooseSort, undoSort } from "~/functions/sortout.functions";
import type { SortItem, SortOverview } from "~/server/sortout.server";

/** Keep, can go, later or nothing, shown at once; the server's answer to a failure puts it back. */
export function useChoices() {
  const qc = useQueryClient();
  const patch = (key: string, choice: SortItem["choice"]) =>
    qc.setQueryData<SortOverview>(["sortout"], (d) => {
      if (!d || !("items" in d)) return d;
      const chosenAt = Math.max(0, ...d.items.map((i) => i.chosenAt ?? 0)) + 1;
      return { ...d, items: d.items.map((i) => (i.key === key ? { ...i, choice, chosenAt: choice && chosenAt } : i)) };
    });
  // One after the other, in the order they were made; nothing has to wait for the answer
  const scope = { id: "sort-choice" };
  const choose = useMutation({
    scope,
    mutationFn: (v: { key: string; choice: NonNullable<SortItem["choice"]> | null }) => chooseSort({ data: v }),
    onMutate: (v) => patch(v.key, v.choice ?? undefined),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["kept"] }),
    onError: () => qc.invalidateQueries({ queryKey: ["sortout"] }),
  });
  const undo = useMutation({
    scope,
    mutationFn: () => undoSort(),
    onSuccess: (key) => {
      if (key) patch(key, undefined);
      return qc.invalidateQueries({ queryKey: ["kept"] });
    },
  });
  return { choose, undo, error: choose.error ?? undo.error };
}
