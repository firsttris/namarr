import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { chooseSort, undoSort } from "~/functions/sortout.functions";
import type { SortItem, SortOverview } from "~/server/sortout.server";

type Choice = NonNullable<SortItem["choice"]>;

const LIST = { queryKey: ["sortout"] };
/** One after the other, in the order they were made; nothing has to wait for the answer. */
const SAVING = { mutationKey: ["sort-choice"], scope: { id: "sort-choice" } };

/** Keep, can go, later or nothing, shown at once; the server's answer to a failure puts it back. */
export function useChoices() {
  const qc = useQueryClient();
  const askAgain = useRef(false);
  /** How often the list had changed when the last choice was put into it. */
  const changes = useRef<number>(undefined);
  const count = () => qc.getQueryState(LIST.queryKey)?.dataUpdateCount;
  /** A list that arrived since was read while the choice was not saved yet. */
  const arrived = () => changes.current !== undefined && changes.current !== count();

  const patch = (key: string, choice: Choice | undefined) =>
    qc.setQueryData<SortOverview>(LIST.queryKey, (d) => {
      if (!d || !("items" in d)) return d;
      const chosenAt = Math.max(0, ...d.items.map((i) => i.chosenAt ?? 0)) + 1;
      return { ...d, items: d.items.map((i) => (i.key === key ? { ...i, choice, chosenAt: choice && chosenAt } : i)) };
    });

  /** An answer that is on its way knows nothing of this choice: it is dropped, and asked for again afterwards. */
  const show = async (key: string, choice: Choice | undefined) => {
    if (qc.isFetching(LIST) || arrived()) askAgain.current = true;
    await qc.cancelQueries(LIST);
    patch(key, choice);
    changes.current = count();
  };
  const settled = () => {
    // This one still counts as pending
    if (qc.isMutating({ mutationKey: SAVING.mutationKey }) <= 1) {
      if (askAgain.current || arrived() || qc.isFetching(LIST)) void qc.invalidateQueries(LIST);
      askAgain.current = false;
      changes.current = undefined;
    }
    return qc.invalidateQueries({ queryKey: ["kept"] });
  };

  const choose = useMutation({
    ...SAVING,
    mutationFn: (v: { key: string; choice: Choice | null; mark?: string }) => chooseSort({ data: v }),
    onMutate: (v) => show(v.key, v.choice ?? undefined),
    onError: () => qc.invalidateQueries(LIST),
    onSettled: settled,
  });
  const undo = useMutation({
    ...SAVING,
    mutationFn: (v: { key: string; previous: Choice | undefined }) => undoSort({ data: { key: v.key } }),
    onMutate: (v) => show(v.key, v.previous),
    onError: () => qc.invalidateQueries(LIST),
    onSettled: settled,
  });
  return { choose, undo, error: choose.error ?? undo.error };
}
