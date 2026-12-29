import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import { Downloads } from "~/components/Downloads";
import { InboxGroupRow } from "~/components/InboxGroup";
import { InboxRow } from "~/components/InboxRow";
import { MatchPicker } from "~/components/MatchPicker";
import { Tabs, tabId, tabPanelId } from "~/components/Tabs";
import { Button, ErrorNote, PageHeader, Panel, StatusNote } from "~/components/ui";
import { approveInbox, assignInbox, getInbox, ignoreInbox } from "~/functions/library.functions";
import { AUTO_APPROVE, INBOX_PAGE } from "~/lib/constants";
import { num, pct } from "~/lib/format";
import { localeOf } from "~/lib/i18n";
import { type Search, searchEnum } from "~/lib/search";
import * as m from "~/paraglide/messages";

const view = searchEnum(["downloads"]);

export const Route = createFileRoute("/inbox")({
  validateSearch: (s: Search): { tab?: "downloads" } => ({ tab: view(s.tab) }),
  loader: () => getInbox(),
  component: Inbox,
});

/** The files to check; with the switch above, as its panel. */
function Wrap({ tabbed, children }: { tabbed: boolean; children: ReactNode }) {
  if (!tabbed) return children;
  return (
    <div
      role="tabpanel"
      id={tabPanelId("inbox", "review")}
      aria-labelledby={tabId("inbox", "review")}
      className="flex flex-col gap-5 sm:gap-6"
    >
      {children}
    </div>
  );
}

function Inbox() {
  const initial = Route.useLoaderData();
  const { tab } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const qc = useQueryClient();
  const [limit, setLimit] = useState(INBOX_PAGE);
  const { data = initial } = useQuery({
    queryKey: ["inbox", limit],
    queryFn: () => getInbox({ data: { groups: limit } }),
    initialData: limit === INBOX_PAGE ? initial : undefined,
    placeholderData: keepPreviousData,
  });
  const [ask, confirmDialog] = useConfirm();
  const [assigning, setAssigning] = useState<(typeof data.groups)[number] | null>(null);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["inbox"] });
    qc.invalidateQueries({ queryKey: ["shell"] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const approve = useMutation({
    mutationFn: (v: { itemIds?: number[]; minConfidence?: number }) => approveInbox({ data: v }),
    onSettled: refresh,
  });
  const ignore = useMutation({
    mutationFn: (v: { itemIds: number[]; undo?: boolean }) => ignoreInbox({ data: v }),
    onSettled: refresh,
  });
  // One note at a time: what the last click did
  const runApprove = (v: { itemIds?: number[]; minConfidence?: number }) => {
    ignore.reset();
    approve.mutate(v);
  };
  const runIgnore = (v: { itemIds: number[]; undo?: boolean }) => {
    approve.reset();
    ignore.mutate(v);
  };
  const busy = approve.isPending || ignore.isPending;
  const approveSure = async () => {
    const ok = await ask({
      title: m.confirm_approveTitle({ pct: pct(AUTO_APPROVE) }),
      body: m.confirm_approveCount({ n: data.sure }),
      confirm: m.dashboard_approveAbove({ pct: pct(AUTO_APPROVE) }),
    });
    if (ok !== null) runApprove({ minConfidence: AUTO_APPROVE });
  };
  const approveGroup = async (name: string, itemIds: number[]) => {
    // One file is approved with one click, as before; several are asked for once.
    const ok =
      itemIds.length === 1 ||
      (await ask({
        title: m.inbox_confirmGroup({ name }),
        body: m.confirm_approveCount({ n: itemIds.length }),
        confirm: m.common_approve(),
      })) !== null;
    if (ok) runApprove({ itemIds });
  };
  const ignored = ignore.variables;
  // The row with the button is gone afterwards: the note takes the focus and stays in view while scrolling
  const note = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (approve.data || ignore.data || approve.error || ignore.error) note.current?.focus({ preventScroll: true });
  }, [approve.data, ignore.data, approve.error, ignore.error]);
  // Only with Quasarr: else the inbox is the files alone
  const downloads = data.downloads !== null;
  const shown = downloads && tab === "downloads" ? "downloads" : "review";
  return (
    <>
      <PageHeader
        title={m.inbox_title()}
        subtitle={shown === "downloads" ? m.inbox_downloadsSubtitle() : m.inbox_subtitle({ n: data.total })}
      >
        {shown === "review" && data.sure > 0 && (
          <Button onClick={approveSure} disabled={busy}>
            {m.dashboard_approveAbove({ pct: pct(AUTO_APPROVE) })}
          </Button>
        )}
      </PageHeader>
      {downloads && (
        <Tabs
          label={m.inbox_title()}
          prefix="inbox"
          tabs={[
            { id: "review", label: m.inbox_viewReview({ n: num(data.total, localeOf()) }) },
            { id: "downloads", label: m.inbox_viewDownloadsCount({ n: num(data.downloads ?? 0, localeOf()) }) },
          ]}
          value={shown}
          onChange={(next) => navigate({ search: { tab: next === "downloads" ? "downloads" : undefined }, replace: true })}
        />
      )}
      {shown === "downloads" ? (
        <div role="tabpanel" id={tabPanelId("inbox", shown)} aria-labelledby={tabId("inbox", shown)} className="flex flex-col gap-4">
          <Downloads />
        </div>
      ) : (
        <Wrap tabbed={downloads}>
          <div ref={note} tabIndex={-1} className="sticky top-3 z-20 rounded-[10px] bg-panel shadow-sm empty:hidden">
            <ErrorNote error={approve.error ?? ignore.error} />
            {approve.data && <StatusNote>{m.inbox_result({ done: approve.data.done, approved: approve.data.approved })}</StatusNote>}
            {ignore.data && ignored?.undo && <StatusNote>{m.inbox_restored({ n: ignore.data.changed })}</StatusNote>}
            {ignore.data && ignored && !ignored.undo && (
              <StatusNote>
                {m.inbox_ignored({ n: ignore.data.changed })}
                <Button size="sm" onClick={() => runIgnore({ itemIds: ignored.itemIds, undo: true })}>
                  {m.common_undo()}
                </Button>
              </StatusNote>
            )}
          </div>
          <Panel>
            {data.total === 0 && <p className="m-0 px-5 py-8 text-sm text-muted">{m.inbox_empty()}</p>}
            {data.groups.map((g, i) =>
              g.itemIds.length === 1 ? (
                <InboxRow
                  key={g.key}
                  entry={g.first}
                  last={i === data.groups.length - 1}
                  busy={busy}
                  onApprove={() => runApprove({ itemIds: g.itemIds })}
                  onIgnore={() => runIgnore({ itemIds: g.itemIds })}
                  onAssign={() => setAssigning(g)}
                />
              ) : (
                <InboxGroupRow
                  key={g.key}
                  group={g}
                  busy={busy}
                  onApprove={(itemIds) => approveGroup(g.title ?? m.inbox_unknownTitle(), itemIds)}
                  onIgnore={(itemIds) => runIgnore({ itemIds })}
                  onAssign={() => setAssigning(g)}
                />
              ),
            )}
          </Panel>
          {data.more > 0 && (
            <Button className="self-center" onClick={() => setLimit(limit + INBOX_PAGE)}>
              {m.inbox_more({ n: num(data.more, localeOf()) })}
            </Button>
          )}
        </Wrap>
      )}
      <MatchPicker
        item={assigning?.first.item ?? null}
        note={assigning && assigning.itemIds.length > 1 ? m.inbox_assignNote({ n: assigning.itemIds.length }) : undefined}
        onClose={() => setAssigning(null)}
        onPick={async (c, remember) => {
          await assignInbox({ data: { itemIds: assigning!.itemIds, match: { id: c.id, kind: c.kind }, remember } });
          refresh();
        }}
      />
      {confirmDialog}
    </>
  );
}
