import { num } from "~/lib/format";
import { localeOf, pickMsg } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import * as m from "~/paraglide/messages";
import { cx, Progress } from "./ui";

export const ANALYSIS_STATUSES = ["pending", "scanning", "matching", "previewing"] as const;

export function isAnalyzing(status: string): boolean {
  return (ANALYSIS_STATUSES as readonly string[]).includes(status);
}

/** Pure state of an analysis progress bar: phase label, optional file counter, and bar fraction / indeterminate flag. */
export function analysisProgressState({
  status,
  done,
  total,
  mode,
  locale = localeOf(),
}: {
  status: string;
  done: number;
  total: number;
  mode?: "media" | "rules" | "both";
  locale?: string;
}): { phase: string; counter?: string; indeterminate: boolean; value: number } {
  const steps = mode === "rules" ? 2 : 3;
  const phase =
    status === "scanning"
      ? m.analysis_stepScanning({ steps })
      : status === "matching"
        ? m.analysis_stepMatching()
        : status === "previewing"
          ? m.analysis_stepPreviewing({ step: steps, steps })
          : (pickMsg(msgGroup.jobStatus, status) ?? status);

  const indeterminate = status === "pending" || total <= 0;
  const counter =
    !indeterminate && total > 0 ? m.analysis_files({ done: num(done, locale), total: num(total, locale), count: total }) : undefined;
  // 100 % is only reached when the job transitions to ready
  const raw = total > 0 ? done / total : 0;
  const value = status === "previewing" ? Math.min(0.99, raw) : Math.min(1, Math.max(0, raw));
  return { phase, counter, indeterminate, value };
}

/**
 * Shared progress display for every job running through `analyze()` (library check, workbench, job page, dashboard):
 * names the current step, shows file progress when known, and animates indeterminately while the total is unknown.
 */
export function AnalysisProgress({
  status,
  done,
  total,
  mode,
  label,
  compact = false,
}: {
  status: string;
  done: number;
  total: number;
  mode?: "media" | "rules" | "both";
  label?: string;
  compact?: boolean;
}) {
  const { phase, counter, indeterminate, value } = analysisProgressState({ status, done, total, mode });
  const text = counter ? `${phase} — ${counter}` : phase;

  return (
    <div className={cx("flex min-w-0 flex-grow flex-col", compact ? "gap-1" : "gap-2")}>
      <div className={cx("flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5", compact ? "text-xs" : "text-sm")}>
        <span role="status" title={phase} className={cx("min-w-0 truncate", compact ? "text-soft" : "font-medium text-strong")}>
          {phase}
        </span>
        {counter && <span className="font-mono text-xs whitespace-nowrap text-muted">{counter}</span>}
      </div>
      <Progress indeterminate={indeterminate} value={value} tone="accent" label={label ?? phase} text={text} />
    </div>
  );
}
