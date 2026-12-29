import type { JobItem } from "@namarr/db/types";

type Runs = Pick<JobItem, "id" | "state" | "excluded" | "targetPath" | "companions">;

/** What the button of the rename page would run: the files that are ready, with the names they would get. */
export const runsOf = <T extends Runs>(items: T[]) => items.filter((i) => i.state === "ready" && !i.excluded && i.targetPath);

/**
 * A short mark of the names on screen, sent along with a run: the server computes it again from its own list and
 * refuses when they differ, so nothing runs under a name the user has not seen (another tab changed the job).
 */
export function runFingerprint(items: Runs[], conflictPolicy: string): string {
  const text = runsOf(items)
    .sort((a, b) => a.id - b.id)
    .map((i) => [i.id, i.targetPath, ...i.companions.map((c) => c.to)].join("\t"))
    .join("\n");
  // FNV-1a, 32 bit: a mark against accidents, not against someone who wants to get around it
  let hash = 0x811c9dc5;
  for (const c of `${conflictPolicy}\n${text}`) hash = Math.imul(hash ^ c.codePointAt(0)!, 0x01000193) >>> 0;
  return hash.toString(36);
}
