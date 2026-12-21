import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useConfirm } from "~/components/ConfirmDialog";
import { InboxRow } from "~/components/InboxRow";
import { Button, ErrorNote, PageHeader, Panel, StatusNote } from "~/components/ui";
import { approveInbox, getInbox } from "~/functions/library.functions";
import { pct } from "~/lib/format";
import { AUTO_APPROVE } from "~/lib/inputs";
import * as m from "~/paraglide/messages";

export const Route = createFileRoute("/inbox")({
  loader: () => getInbox(),
  component: Inbox,
});

function Inbox() {
  const initial = Route.useLoaderData();
  const qc = useQueryClient();
  const { data = initial } = useQuery({ queryKey: ["inbox"], queryFn: () => getInbox(), initialData: initial });
  const [ask, confirmDialog] = useConfirm();
  const approve = useMutation({
    mutationFn: (v: { itemIds?: number[]; minConfidence?: number }) => approveInbox({ data: v }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inbox"] });
      qc.invalidateQueries({ queryKey: ["shell"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
    },
  });
  const sure = data.filter((e) => e.item.confidence >= AUTO_APPROVE && e.item.targetPath).length;
  const approveSure = async () => {
    const ok = await ask({
      title: m.confirm_approveTitle({ pct: pct(AUTO_APPROVE) }),
      body: m.confirm_approveCount({ n: sure }),
      confirm: m.dashboard_approveAbove({ pct: pct(AUTO_APPROVE) }),
    });
    if (ok !== null) approve.mutate({ minConfidence: AUTO_APPROVE });
  };
  return (
    <>
      <PageHeader title={m.inbox_title()} subtitle={m.inbox_subtitle({ n: data.length })}>
        {sure > 0 && (
          <Button onClick={approveSure} disabled={approve.isPending}>
            {m.dashboard_approveAbove({ pct: pct(AUTO_APPROVE) })}
          </Button>
        )}
      </PageHeader>
      <ErrorNote error={approve.error} />
      {approve.data && <StatusNote>{m.inbox_result({ done: approve.data.done, approved: approve.data.approved })}</StatusNote>}
      <Panel>
        {data.length === 0 && <p className="m-0 px-5 py-8 text-sm text-muted">{m.inbox_empty()}</p>}
        {data.map((entry, i) => (
          <InboxRow
            key={entry.item.id}
            entry={entry}
            last={i === data.length - 1}
            busy={approve.isPending}
            onApprove={() => approve.mutate({ itemIds: [entry.item.id] })}
          />
        ))}
      </Panel>
      {confirmDialog}
    </>
  );
}
