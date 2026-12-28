import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { getInboxItems } from "~/functions/library.functions";
import { INBOX_PAGE } from "~/lib/constants";
import { num, pct } from "~/lib/format";
import { localeOf, useLocalize } from "~/lib/i18n";
import * as m from "~/paraglide/messages";
import { InboxRow } from "./InboxRow";
import { ChevronIcon } from "./icons";
import { Button, ErrorNote, Poster, Progress } from "./ui";

type Group = {
  key: string;
  matched: boolean;
  title: string | null;
  year: number | null;
  poster: string | null;
  season: number | null;
  reason: string | null;
  confidence: number;
  itemIds: number[];
  ready: number[];
};

type Props = {
  group: Group;
  busy?: boolean;
  onApprove: (itemIds: number[]) => void;
  onIgnore: (itemIds: number[]) => void;
  onAssign: () => void;
};

/** Files that wait for the same decision: one row for all of them, opened to see each. */
export function InboxGroupRow({ group, busy, onApprove, onIgnore, onAssign }: Props) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(INBOX_PAGE);
  const localize = useLocalize();
  const listId = useId();
  const n = (x: number) => num(x, localeOf());
  const name = `${group.title ?? m.inbox_unknownTitle()}${group.year ? ` (${group.year})` : ""}`;
  return (
    <section aria-label={name} className="border-b border-row last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 sm:px-5 lg:flex-nowrap">
        <Poster title={group.title ?? undefined} src={group.poster ?? undefined} />
        <div className="flex min-w-0 flex-grow basis-48 flex-col gap-1.5">
          <h2 className="m-0 text-sm font-semibold [overflow-wrap:anywhere]">
            {name}
            {group.season !== null && <span className="font-normal text-muted">{m.preview_season({ n: group.season })}</span>}
          </h2>
          <div className="text-xs text-muted">
            {group.matched ? m.inbox_groupFiles({ n: group.itemIds.length }) : m.inbox_groupUnmatched({ n: group.itemIds.length })}
          </div>
          {group.reason && <div className="text-xs text-muted">{localize(group.reason)}</div>}
          <button
            type="button"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(!open)}
            className="flex min-h-6 w-fit cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-xs text-accent pointer-coarse:min-h-11"
          >
            <ChevronIcon direction={open ? "up" : "down"} />
            {open ? m.inbox_hideFiles() : m.inbox_showFiles()}
          </button>
        </div>
        {group.confidence > 0 && (
          <div className="flex w-24 flex-shrink-0 flex-col gap-1.5">
            <div className="text-[13px] font-semibold">
              {group.matched ? m.inbox_fromPct({ pct: pct(group.confidence) }) : pct(group.confidence)}
            </div>
            <Progress
              value={group.confidence}
              tone={group.confidence >= 0.8 ? "info" : "accent"}
              label={m.common_confidence()}
              text={pct(group.confidence)}
            />
          </div>
        )}
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          <Button onClick={() => onIgnore(group.itemIds)} disabled={busy} aria-label={m.inbox_ignoreGroup({ name })}>
            {m.inbox_ignore()}
          </Button>
          <Button onClick={onAssign} disabled={busy} aria-label={m.inbox_assignGroup({ name })}>
            {m.inbox_assign()}
          </Button>
          {group.ready.length > 0 && (
            <Button onClick={() => onApprove(group.ready)} disabled={busy} aria-label={m.inbox_approveGroup({ name })}>
              {m.inbox_approveN({ n: n(group.ready.length) })}
            </Button>
          )}
        </div>
      </div>
      {open && (
        <div id={listId} className="border-t border-row bg-panel-2 sm:pl-6">
          <GroupFiles itemIds={group.itemIds.slice(0, limit)} shared={group.reason} busy={busy} onApprove={onApprove} onIgnore={onIgnore} />
          {group.itemIds.length > limit && (
            <div className="px-4 py-3 sm:px-5">
              <Button size="sm" onClick={() => setLimit(limit + INBOX_PAGE)}>
                {m.inbox_more({ n: n(group.itemIds.length - limit) })}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function GroupFiles({
  itemIds,
  shared,
  busy,
  onApprove,
  onIgnore,
}: { itemIds: number[]; shared: string | null } & Pick<Props, "busy" | "onApprove" | "onIgnore">) {
  const { data, error } = useQuery({
    queryKey: ["inbox", "items", itemIds],
    queryFn: async () => {
      const pages: number[][] = [];
      for (let i = 0; i < itemIds.length; i += INBOX_PAGE) pages.push(itemIds.slice(i, i + INBOX_PAGE));
      return (await Promise.all(pages.map((page) => getInboxItems({ data: { itemIds: page } })))).flat();
    },
    placeholderData: (previous) => previous,
  });
  if (error) return <ErrorNote error={error} />;
  if (!data) return <p className="m-0 px-5 py-4 text-sm text-muted">{m.common_loading()}</p>;
  return data.map((entry, i) => (
    <InboxRow
      key={entry.item.id}
      grouped
      shared={shared}
      entry={entry}
      last={i === data.length - 1}
      busy={busy}
      onApprove={() => onApprove([entry.item.id])}
      onIgnore={() => onIgnore([entry.item.id])}
    />
  ));
}
