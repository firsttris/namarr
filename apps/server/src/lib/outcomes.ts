/**
 * What became of a job, in words: the list of jobs, the job page and the start page say the same. While it runs, they
 * say its step instead.
 */
import type { JobOutcome } from "@namarr/db/types";
import * as m from "~/paraglide/messages";

export const OUTCOMES: Record<JobOutcome, { label: () => string; tone: string }> = {
  running: { label: m.outcome_running, tone: "text-info" },
  review: { label: m.outcome_review, tone: "text-accent" },
  done: { label: m.outcome_done, tone: "text-ok" },
  failed: { label: m.outcome_failed, tone: "text-danger" },
  undone: { label: m.jobStatus_undone, tone: "text-muted" },
  cancelled: { label: m.jobStatus_cancelled, tone: "text-muted" },
  idle: { label: m.outcome_idle, tone: "text-muted" },
};

const RUNNING = ["pending", "scanning", "matching", "previewing", "executing"];

/** The outcome that stands for a job with this status; none while it runs. `status` may be newer than `outcome`. */
export const finished = (status: string, outcome?: JobOutcome): JobOutcome | undefined =>
  outcome === "running" || RUNNING.includes(status) ? undefined : outcome;
