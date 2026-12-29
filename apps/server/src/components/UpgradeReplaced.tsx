import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import { Button, ErrorNote, StatusNote } from "~/components/ui";
import { deleteBackupsFn } from "~/functions/check.functions";
import { undoJob } from "~/functions/jobs.functions";
import { getReplaced } from "~/functions/upgrade.functions";
import { num } from "~/lib/format";
import { localeOf, useLocalize } from "~/lib/i18n";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

/** A replacement made on this page: which download, which of its files, and what it is called. */
export type Replacing = { downloadId: string; itemIds: number[]; name: string };

const KEY = "namarr.upgrade.replaced";

const stored = (): Replacing[] => {
  try {
    const found = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(found) ? found : [];
  } catch {
    return [];
  }
};

/** What was replaced here, kept for this tab of the browser, so that a look elsewhere does not lose it. */
export function useReplacements() {
  const [list, setList] = useState<Replacing[]>([]);
  useEffect(() => setList(stored()), []);
  const change = useCallback((of: (before: Replacing[]) => Replacing[]) => {
    setList((before) => {
      const next = of(before);
      try {
        sessionStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        // Without storage it is kept while the page is open
      }
      return next;
    });
  }, []);
  const add = useCallback((r: Replacing) => change((all) => [...all.filter((a) => a.downloadId !== r.downloadId), r]), [change]);
  const remove = useCallback((downloadId: string) => change((all) => all.filter((a) => a.downloadId !== downloadId)), [change]);
  return { list, add, remove };
}

function Replaced({ of, onDone, onAct }: { of: Replacing; onDone: (said?: string) => void; onAct: () => void }) {
  const qc = useQueryClient();
  const locale = localeOf();
  const localize = useLocalize();
  const [ask, dialog] = useConfirm();
  const query = useQuery({
    queryKey: ["library", "upgrade", "replaced", of.downloadId, of.itemIds],
    queryFn: () => getReplaced({ data: { downloadId: of.downloadId, itemIds: of.itemIds } }),
    refetchInterval: (q) => (q.state.data?.running ? 1500 : false),
  });
  // An answer kept from before says nothing about this replacement
  const data = query.isFetchedAfterMount ? query.data : undefined;
  // Nothing was replaced after all, or it was taken back elsewhere
  const nothing = data && !data.running && !data.operationIds.length;
  useEffect(() => {
    if (nothing) onDone();
  }, [nothing, onDone]);
  const refresh = () => qc.invalidateQueries({ queryKey: ["library"] });
  const undo = useMutation({
    mutationFn: (operationIds: number[]) => undoJob({ data: { operationIds } }),
    onMutate: onAct,
    onSuccess: async (result) => {
      await refresh();
      // What could not be taken back stays in the note, with the reason
      if (!result.failed.length) onDone(m.upgrade_undone());
    },
  });
  const drop = useMutation({
    mutationFn: (operationIds: number[]) => deleteBackupsFn({ data: { operationIds } }),
    onMutate: onAct,
    onSuccess: async (result) => {
      await refresh();
      await qc.invalidateQueries({ queryKey: ["backups"] });
      onDone(result.kept ? m.upgrade_dropKept({ n: num(result.kept, locale) }) : m.upgrade_dropped());
    },
  });
  if (!data || data.running || !data.operationIds.length) return <ErrorNote error={query.error} />;
  const size = formatBytes(data.bytes, locale);
  const n = data.backups.length;
  const name = data.year ? `${data.title} (${data.year})` : data.title || of.name;
  const confirmDrop = async () => {
    const ok = await ask({
      title: m.upgrade_dropTitle(),
      body: <p className="m-0">{m.upgrade_dropBody({ n: num(n, locale), size })}</p>,
      confirm: m.upgrade_dropBackup(),
    });
    if (ok !== null) drop.mutate(data.backups);
  };
  return (
    <section
      role="status"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-ok/40 bg-ok/10 px-4 py-3 sm:px-5"
    >
      <div className="min-w-0 flex-grow basis-64">
        <h2 className="m-0 text-base font-semibold text-ok [overflow-wrap:anywhere]">{m.upgrade_replaced({ name })}</h2>
        <p className="m-0 text-[13px] text-muted">
          {n === 0
            ? m.upgrade_replacedNew()
            : n === 1
              ? m.upgrade_replacedBackup({ size })
              : m.upgrade_replacedBackups({ n: num(n, locale), size })}{" "}
          {n > 0 && (
            <Link to="/library" search={{ tab: "trash" }} className="pointer-coarse:py-3">
              {m.gone_toBackups()} →
            </Link>
          )}
        </p>
        {undo.data?.failed.map((f) => (
          <p key={f.id} role="alert" className="m-0 text-xs text-danger [overflow-wrap:anywhere]">
            {m.upgrade_undoFailed({ why: localize(f.reason) })}
          </p>
        ))}
        <ErrorNote error={undo.error ?? drop.error} />
      </div>
      <Button size="sm" disabled={undo.isPending || drop.isPending} onClick={() => undo.mutate(data.operationIds)}>
        {m.upgrade_undo()}
      </Button>
      {n > 0 && (
        <Button size="sm" disabled={undo.isPending || drop.isPending} onClick={() => void confirmDrop()}>
          {m.upgrade_dropBackup()}
        </Button>
      )}
      {dialog}
    </section>
  );
}

/** A note per replacement, with the ways back and to be done with the old file. */
export function UpgradeReplaced(props: { list: Replacing[]; onRemove: (downloadId: string) => void; onAct: () => void }) {
  const { list, onRemove, onAct } = props;
  const [said, setSaid] = useState<string>();
  return (
    <>
      {said && <StatusNote>{said}</StatusNote>}
      {list.map((r) => (
        <Replaced
          key={r.downloadId}
          of={r}
          onAct={onAct}
          onDone={(text) => {
            if (text) setSaid(text);
            onRemove(r.downloadId);
          }}
        />
      ))}
    </>
  );
}
