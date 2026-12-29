import type { Action, ConflictPolicy } from "@namarr/core/fileops";
import type { Rule } from "@namarr/core/rules";

/**
 * What the rename page holds that the job does not: the choices at the bottom and the rule that was picked. Kept
 * while the user is on the page of a rule, or reloads.
 */
export type RenameMemory = {
  action?: Action;
  conflict?: ConflictPolicy;
  /** Music: the two boxes above the choices. */
  tags?: boolean;
  cover?: boolean;
  /** Id of the rule that was picked, to name it even after "only this time". */
  rule?: string;
};

const keyOf = (jobId: number) => `namarr.rename.${jobId}`;

export function readMemory(jobId: number): RenameMemory {
  try {
    return JSON.parse(sessionStorage.getItem(keyOf(jobId)) ?? "{}") as RenameMemory;
  } catch {
    return {};
  }
}

export function remember(jobId: number, patch: RenameMemory): void {
  try {
    sessionStorage.setItem(keyOf(jobId), JSON.stringify({ ...readMemory(jobId), ...patch }));
  } catch {
    // Private mode without storage: the choices are asked again
  }
}

/** A rule read from a file, on its way from the list to the page that shows it. */
let imported: { name: string; steps: Rule[] } | undefined;
export const handOver = (rule: typeof imported) => {
  imported = rule;
};
export const takeOver = () => imported;
