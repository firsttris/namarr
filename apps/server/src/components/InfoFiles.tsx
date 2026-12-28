import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { Button, Chip, ErrorNote, Panel, PanelHeader } from "~/components/ui";
import { previewNfoFn, writeNfoFn } from "~/functions/nfo.functions";
import { useLocalize } from "~/lib/i18n";
import * as m from "~/paraglide/messages";
import type { NfoRow } from "~/server/nfo.server";

const stateName = (state: NfoRow["state"]) =>
  ({ write: m.nfo_state_write, renew: m.nfo_state_renew, same: m.nfo_state_same, kept: m.nfo_state_kept, skip: m.nfo_state_skip })[state]();
const writable = (row: NfoRow) => row.state === "write" || row.state === "renew";

/** The preview of the info files of a series: what each gets, what stays, and why. */
export function InfoFiles({ titleId, only, onClose }: { titleId: number; only?: number[]; onClose: () => void }) {
  const client = useQueryClient();
  const localize = useLocalize();
  const heading = useId();
  const section = useRef<HTMLDivElement>(null);
  const key = ["nfo", titleId];
  // Always as the files are now: an old look must not be written
  const query = useQuery({
    queryKey: key,
    queryFn: () => previewNfoFn({ data: { titleId } }),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const [unticked, setUnticked] = useState<Set<number>>(new Set());
  const write = useMutation({
    mutationFn: (rows: NfoRow[]) => writeNfoFn({ data: { titleId, picks: rows.map((r) => ({ fileId: r.fileId, digest: r.digest! })) } }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ["library", "title", titleId] });
      return client.invalidateQueries({ queryKey: key });
    },
  });
  // Opened from further down the page: go to it
  // Closed again, the focus goes back to the button that opened it
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    opener.current ??= document.activeElement as HTMLElement | null;
    section.current?.focus({ preventScroll: true });
    section.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const close = () => {
    onClose();
    opener.current?.focus();
  };
  const rows = (query.data?.rows ?? []).filter((r) => !only || only.includes(r.fileId));
  const picked = rows.filter((r) => writable(r) && !unticked.has(r.fileId));
  const toggle = (fileId: number) =>
    setUnticked((all) => {
      const next = new Set(all);
      if (!next.delete(fileId)) next.add(fileId);
      return next;
    });

  return (
    <Panel aria-labelledby={heading}>
      <div ref={section} tabIndex={-1} className="scroll-mt-20 outline-none">
        <PanelHeader id={heading} title={m.nfo_title()}>
          <Button size="sm" onClick={close}>
            {m.common_close()}
          </Button>
        </PanelHeader>
        <div className="flex flex-col gap-3 px-4 py-4 sm:px-5">
          <p className="m-0 text-[13px] text-muted">{m.nfo_hint()}</p>
          {query.isPending && (
            <p role="status" className="m-0 text-[13px] text-muted">
              {m.nfo_loading()}
            </p>
          )}
          <ErrorNote error={query.error && localize(query.error.message)} onRetry={() => query.refetch()} />
          {rows.length > 0 && (
            <ul className="m-0 flex max-h-[28rem] list-none flex-col divide-y divide-row overflow-y-auto rounded-lg border border-line p-0">
              {rows.map((row) => (
                <li key={row.fileId} className="flex flex-col gap-1 px-3 py-2">
                  <div className="flex items-start gap-2.5">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 flex-shrink-0"
                      aria-label={row.name}
                      disabled={!writable(row)}
                      checked={writable(row) && !unticked.has(row.fileId)}
                      onChange={() => toggle(row.fileId)}
                    />
                    <span className="min-w-0 flex-grow font-mono text-xs break-all text-soft">{row.name}</span>
                    <Chip tone={writable(row) ? "ok" : "muted"}>{stateName(row.state)}</Chip>
                  </div>
                  {row.reason && <p className="m-0 pl-[26px] text-xs text-muted">{localize(row.reason)}</p>}
                  {writable(row) && (
                    <details className="pl-[26px]">
                      <summary className="cursor-pointer text-xs text-muted pointer-coarse:py-2">{m.nfo_content()}</summary>
                      <pre className="m-0 mt-1 max-h-60 overflow-auto rounded-md bg-panel-2 p-2 font-mono text-[11px] whitespace-pre-wrap text-soft">
                        {row.content}
                      </pre>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          )}
          <ErrorNote error={write.error && localize(write.error.message)} />
          {write.data && (
            <div role="status" className="flex flex-col gap-1 text-[13px]">
              {write.data.written > 0 && <span className="text-ok">{m.nfo_done({ n: write.data.written })}</span>}
              {write.data.failed.map((f) => (
                <span key={f.file} className="text-danger">
                  {f.file}: {localize(f.reason)}
                </span>
              ))}
              {write.data.written > 0 && <span className="text-muted">{m.nfo_refreshHint()}</span>}
            </div>
          )}
          {query.data && (
            <div>
              {picked.length > 0 ? (
                <Button variant="accent" onClick={() => write.mutate(picked)} disabled={write.isPending || query.isFetching}>
                  {picked.length === 1 ? m.nfo_writeOne() : m.nfo_write({ n: picked.length })}
                </Button>
              ) : (
                <p className="m-0 text-[13px] text-muted">{m.nfo_nothing()}</p>
              )}
            </div>
          )}
        </div>
      </div>
    </Panel>
  );
}
