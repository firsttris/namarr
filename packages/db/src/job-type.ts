/** The kind of a job as the pages name it. Safe for browser code. */
export const JOB_TYPES = ["download", "watch", "workbench", "check"] as const;
export type JobType = (typeof JOB_TYPES)[number];

/** `check`: the library folder, for a job the library check started. */
export function jobTypeOf(kind: string, check?: string | null): JobType {
  if (check) return "check";
  if (kind === "quasarr" || kind === "hook") return "download";
  return kind === "watch" ? "watch" : "workbench";
}
