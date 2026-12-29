import { msg } from "@namarr/core/i18n";
import type { MatchResult } from "@namarr/core/matcher";
import type { JobItem } from "@namarr/db/types";
import { AUTO_APPROVE } from "~/lib/constants";
import * as m from "~/paraglide/messages";

/** What the preview can be narrowed down to, in the order and the words of the counts below it. */
export const PREVIEW_STATES = {
  ready: m.states_ready,
  review: m.workbench_review,
  noMatch: m.workbench_noMatch,
  conflicts: () => m.workbench_conflicts({ n: 2 }),
  skipped: m.states_skipped,
  done: m.states_done,
  failed: m.states_failed,
  undone: m.states_undone,
  unsure: m.workbench_unsure,
};
export type PreviewState = keyof typeof PREVIEW_STATES;

const TAKEN = msg("jobs_reason_takenByOtherJob");

/** Skipped is also what has the right name already, was left out by hand or found its target taken: still there. */
export const isThere = (i: JobItem) => {
  const parsed = i.parsedJson as { sample?: boolean; extra?: boolean } | null;
  return i.state !== "skipped" || !(parsed?.sample || parsed?.extra || i.reasons.includes(TAKEN));
};

/** Recognized well enough to count in the library. */
export function isSure(item: JobItem): boolean {
  const match = item.matchJson as MatchResult | null;
  return Boolean(match?.best) && (match!.overridden || item.approved || match!.confidence >= AUTO_APPROVE);
}

/** The states a file counts for; a failed one without a match counts twice. */
export function statesOf(i: JobItem): PreviewState[] {
  const out: PreviewState[] = [];
  const skipped = i.excluded || i.state === "skipped";
  if (skipped) out.push("skipped");
  else if (i.state === "ready" || i.state === "done" || i.state === "failed" || i.state === "undone") out.push(i.state);
  // Without a target it waits for a match, not for an approval
  else if (i.state === "needs_review" && i.targetPath) out.push("review");
  if (!skipped && !i.targetPath && i.state !== "done" && i.state !== "undone") out.push("noMatch");
  if (i.conflict && !i.excluded) out.push("conflicts");
  return out;
}

/** `q`: every word in the old or the new path, in any order. */
export function filterItems(items: JobItem[], q: string, state?: PreviewState): JobItem[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length && !state) return items;
  return items.filter((i) => {
    // "unsure" is what a refresh of the library links to: no count of the preview, only shown by that link
    if (state === "unsure" ? !(isThere(i) && !isSure(i)) : state && !statesOf(i).includes(state)) return false;
    const text = `${i.sourcePath}\n${i.targetPath ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** Files changed by hand in the preview: matching anew starts over and forgets that. */
export const changedByHand = (items: JobItem[]) =>
  items.filter((i) => i.state !== "done" && (i.excluded || i.approved || i.overrideTarget !== null || matchedByHand(i))).length;

/** Also in the inbox, where a match is chosen before the file is approved. */
const matchedByHand = (i: JobItem) =>
  Boolean((i.matchJson as MatchResult | null)?.reasons?.some((r) => /jobs_reason_chosenManually|jobs_doubt_numbered/.test(r)));
