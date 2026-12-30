/** Which checks belong to one run of "Refresh": what the line afterwards tells about. */
export type RunJob = { jobId: number; name: string };

export type Run = {
  jobs: RunJob[];
  failed: { name: string; error: unknown }[];
  /** Still being collected: what is seen running now belongs to it, else it starts a new one. */
  open: boolean;
};

export const NO_RUN: Run = { jobs: [], failed: [], open: false };

export const joinJobs = (a: RunJob[], b: RunJob[]) => [...new Map([...a, ...b].map((j) => [j.jobId, j])).values()];

/**
 * The run once these are seen running. A job of the run that just closed may be reported as running once more, by a
 * live event that arrives late: it is the same run still, or the other folders would be gone from it.
 */
export function seenRunning(run: Run, now: RunJob[]): Run {
  const same = run.open || now.every((n) => run.jobs.some((j) => j.jobId === n.jobId));
  return same ? { ...run, jobs: joinJobs(run.jobs, now), open: true } : { jobs: now, failed: [], open: true };
}
