import type { MatchResult } from "@namarr/core/matcher";
import type { Parsed } from "@namarr/core/types";
import { Link } from "@tanstack/react-router";
import { pct, splitTarget } from "~/lib/format";
import { useLocalize } from "~/lib/i18n";
import * as m from "~/paraglide/messages";
import { Button, buttonClass, PathName, Poster, Progress } from "./ui";

export type InboxEntry = {
  reason: string;
  targetRoots: string[];
  item: {
    id: number;
    jobId: number;
    sourcePath: string;
    targetPath: string | null;
    confidence: number;
    parsedJson: unknown;
    matchJson: unknown;
  };
};

/** One uncertain match: old name, proposed name, why it waits, confidence, approve. */
export function InboxRow({
  entry,
  onApprove,
  onIgnore,
  onAssign,
  busy,
  last,
  grouped,
  shared,
}: {
  entry: InboxEntry;
  onApprove: () => void;
  onIgnore?: () => void;
  /** Assign a match right here; offered while the file has none. */
  onAssign?: () => void;
  busy?: boolean;
  last?: boolean;
  /** Below the row of its group, which already shows the poster. */
  grouped?: boolean;
  /** What the group says already for all of its files. */
  shared?: string | null;
}) {
  const localize = useLocalize();
  const { item } = entry;
  const match = item.matchJson as MatchResult | null;
  const parsed = item.parsedJson as Parsed | null;
  const fileName = item.sourcePath.split("/").at(-1)!;
  const target = item.targetPath ? splitTarget(item.targetPath, entry.targetRoots) : null;
  const tone = item.confidence >= 0.8 ? "info" : "accent";
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 sm:flex-nowrap sm:px-5 ${last ? "" : "border-b border-row"}`}>
      {!grouped && <Poster title={match?.best?.title ?? parsed?.title} src={match?.best?.poster} />}
      <div className="flex min-w-0 flex-grow basis-48 flex-col gap-1.5">
        <div className="truncate font-mono text-xs text-dim" title={item.sourcePath}>
          {fileName}
        </div>
        <div className="font-mono text-[13px] text-ink">
          {target ? (
            <PathName path={item.targetPath!} dir={target.dir} file={target.file} />
          ) : (
            <span className="text-muted">{m.inbox_noTarget()}</span>
          )}
        </div>
        {entry.reason !== shared && <div className="text-xs text-muted">{localize(entry.reason)}</div>}
      </div>
      {item.confidence > 0 && (
        <div className="flex w-24 flex-shrink-0 flex-col gap-1.5">
          <div className="text-[13px] font-semibold">{pct(item.confidence)}</div>
          <Progress value={item.confidence} tone={tone} label={m.common_confidence()} text={pct(item.confidence)} />
        </div>
      )}
      <div className="ml-auto flex flex-wrap justify-end gap-2">
        {onIgnore && (
          <Button onClick={onIgnore} disabled={busy} aria-label={m.inbox_ignoreFile({ file: fileName })}>
            {m.inbox_ignore()}
          </Button>
        )}
        <Link to="/rename" search={{ job: item.jobId, item: item.id }} className={buttonClass()}>
          {item.targetPath ? m.common_change() : m.inbox_openInWorkbench()}
        </Link>
        {item.targetPath ? (
          <Button onClick={onApprove} disabled={busy} aria-label={m.inbox_approveFile({ file: fileName })}>
            {m.common_approve()}
          </Button>
        ) : (
          onAssign && (
            <Button onClick={onAssign} disabled={busy} aria-label={m.inbox_assignGroup({ name: fileName })}>
              {m.inbox_assign()}
            </Button>
          )
        )}
      </div>
    </div>
  );
}
