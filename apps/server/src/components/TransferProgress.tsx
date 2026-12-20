import { localeOf } from "~/lib/i18n";
import { formatBytes, type Transfer, transferStats } from "~/lib/transfer";
import * as m from "~/paraglide/messages";
import { cx, Progress } from "./ui";

function timeLeft(seconds: number): string {
  return seconds >= 90 ? m.transfer_leftMinutes({ n: Math.round(seconds / 60) }) : m.transfer_leftSeconds({ n: seconds });
}

/**
 * Bytes of a running move or copy: bar, file, amount, speed and time left. Without a byte event
 * yet (renames are instant, the first event follows the start) it falls back to the file count.
 */
export function TransferProgress({
  transfer,
  done,
  total,
  compact = false,
}: {
  transfer?: Transfer;
  done: number;
  total: number;
  compact?: boolean;
}) {
  const locale = localeOf();
  if (!transfer || transfer.total === 0) {
    return <Progress value={total ? done / total : 0.05} label={m.dashboard_progress()} text={total ? `${done} / ${total}` : undefined} />;
  }
  const { fraction, rate, secondsLeft } = transferStats(transfer);
  const amount = m.transfer_amount({ done: formatBytes(transfer.done, locale), total: formatBytes(transfer.total, locale) });
  const details = [amount, rate !== null && `${formatBytes(rate, locale)}/s`, secondsLeft !== null && timeLeft(secondsLeft)]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className={cx("flex min-w-0 flex-grow flex-col", compact ? "gap-1" : "gap-2")}>
      {!compact && (
        <div className="truncate text-sm" title={transfer.file}>
          {m.transfer_file({ file: transfer.file })}
        </div>
      )}
      <Progress value={fraction} label={m.dashboard_progress()} text={amount} />
      <div className="truncate text-xs text-soft" aria-live="polite">
        {details}
      </div>
    </div>
  );
}
