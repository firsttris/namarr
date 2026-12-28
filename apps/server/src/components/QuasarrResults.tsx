import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button, cx, ErrorNote, Panel } from "~/components/ui";
import { grabQuasarrFn, type searchQuasarrFn } from "~/functions/collection.functions";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

type Result = Awaited<ReturnType<typeof searchQuasarrFn>>;
type Release = Result["items"][number];
const MISMATCH = {
  wrong_title: m.quasarr_mismatchTitle,
  wrong_season: m.quasarr_mismatchSeason,
  wrong_episode: m.quasarr_mismatchEpisode,
};

/** What Quasarr found, with a button to download each. `about`: what the download is for, so that the import knows it. Takes the focus and gives it back when closed. */
export function QuasarrResults<R extends Release = Release>(props: {
  label: string;
  search: { isPending: boolean; error: unknown; data?: Omit<Result, "items"> & { items: R[] } };
  category: "tv" | "movies";
  about?: { titleId?: number; season?: number; episode?: number; wish?: boolean };
  /** What else to say about a release; then its own line of facts is left out. */
  details?: (release: R) => ReactNode;
  /** Above the list. */
  note?: ReactNode;
  onClose: () => void;
  /** Inside of a panel already. */
  plain?: boolean;
}) {
  const { search } = props;
  const qc = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    opener.current = document.activeElement;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const close = () => {
    props.onClose();
    if (opener.current instanceof HTMLElement) opener.current.focus();
  };
  const [grabbed, setGrabbed] = useState<Set<string>>(new Set());
  const grab = useMutation({
    mutationFn: (rel: { id: string; title: string }) =>
      grabQuasarrFn({ data: { ...props.about, releaseId: rel.id, title: rel.title, category: props.category } }),
    onSuccess: (_, rel) => {
      setGrabbed((prev) => new Set([...prev, rel.id]));
      void qc.invalidateQueries({ queryKey: ["quasarr", "downloads"] });
    },
  });
  const Frame = props.plain ? "div" : Panel;
  return (
    <Frame className={cx("flex flex-col gap-3", props.plain ? "border-t border-row px-4 py-3 sm:px-5" : "p-4 sm:p-5")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 ref={heading} tabIndex={-1} className="m-0 scroll-my-24 text-base font-semibold outline-none">
          {m.settings_quasarr()}: {props.label}
        </h2>
        <Button size="sm" onClick={close}>
          {m.common_close()}
        </Button>
      </div>
      <p role="status" className="m-0 text-sm text-muted empty:hidden">
        {search.isPending
          ? m.quasarr_searching()
          : search.data && (search.data.items.length ? m.quasarr_resultCount({ n: search.data.items.length }) : m.quasarr_noResults())}
      </p>
      <ErrorNote error={search.error ?? grab.error} />
      {props.note}
      {search.data && !search.data.complete && (
        <p role="status" className="m-0 rounded-lg bg-panel-2 px-3 py-2 text-xs text-accent">
          {m.quasarr_partialResults()}
        </p>
      )}
      {search.data && search.data.items.length > 0 && (
        <ul className="m-0 flex list-none flex-col p-0">
          {search.data.items.map((rel) => (
            <li
              key={rel.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 border-0 border-b border-solid border-row py-2.5 text-sm"
            >
              <div className="flex min-w-0 flex-grow flex-col gap-0.5">
                <span className="break-all font-mono text-xs text-strong">{rel.title}</span>
                {props.details?.(rel)}
                <div className="flex flex-wrap gap-2 text-xs text-muted">
                  {!props.details && rel.resolution && <span>{rel.resolution}</span>}
                  {!props.details && rel.source && <span>{rel.source}</span>}
                  {!props.details && rel.videoCodec && <span>{rel.videoCodec}</span>}
                  {!props.details && rel.languages.length > 0 && <span>{rel.languages.join(", ").toUpperCase()}</span>}
                  {!props.details && rel.sizeBytes !== null && <span>{formatBytes(rel.sizeBytes)}</span>}
                  {rel.sourceKey && <span className="font-mono">[{rel.sourceKey}]</span>}
                  {rel.mismatch && <span className="text-danger">{MISMATCH[rel.mismatch]()}</span>}
                </div>
              </div>
              <Button
                size="sm"
                variant={grabbed.has(rel.id) || rel.mismatch ? undefined : "accent"}
                disabled={grabbed.has(rel.id) || grab.isPending}
                onClick={() => grab.mutate(rel)}
              >
                {grabbed.has(rel.id) ? m.quasarr_downloaded() : m.quasarr_download()}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Frame>
  );
}
