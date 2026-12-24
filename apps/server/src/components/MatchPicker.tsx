import type { MatchResult } from "@namarr/core/matcher";
import type { MediaCandidate, Parsed } from "@namarr/core/types";
import type { JobItem } from "@namarr/db/types";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { searchProvider } from "~/functions/jobs.functions";
import * as m from "~/paraglide/messages";
import { Button, cx, ErrorNote, inputClass, Poster, Select } from "./ui";

type Props = {
  item: JobItem | null;
  /** Shown instead of the file name when the choice holds for several files. */
  note?: string;
  onClose: () => void;
  onPick: (candidate: MediaCandidate, remember: boolean) => Promise<unknown>;
};

/** Search dialog: posters, year, episode count, alternatives from the matcher first. */
export function MatchPicker({ item, note, onClose, onPick }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const parsed = item?.parsedJson as Parsed | undefined;
  const match = item?.matchJson as MatchResult | null | undefined;
  const [q, setQ] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [kind, setKind] = useState<"movie" | "series" | "album">("series");
  // Off unless asked for: a remembered decision changes every later file with this title.
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!item) {
      dialog.current?.close();
      return;
    }
    const title = parsed?.title ?? "";
    setQ(title);
    setSubmitted(title);
    setKind(parsed?.kind.value === "track" ? "album" : parsed?.kind.value === "movie" ? "movie" : "series");
    setError(null);
    setRemember(false);
    if (!dialog.current?.open) dialog.current?.showModal();
  }, [item, parsed]);

  const results = useQuery({
    queryKey: ["search", kind, submitted, item?.jobId],
    queryFn: () => searchProvider({ data: { q: submitted, kind, jobId: item?.jobId } }),
    enabled: Boolean(item && submitted),
  });

  const alternatives = [match?.best, ...(match?.alternatives ?? []).map((a) => a.candidate)].filter(
    (c): c is MediaCandidate => Boolean(c) && c!.kind === kind,
  );
  const seen = new Set(alternatives.map((a) => a.id));
  const list = [...alternatives, ...(results.data ?? []).filter((r) => !seen.has(r.id))];

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      aria-labelledby="picker-h"
      className="m-auto w-[min(680px,calc(100vw-32px))] rounded-[14px] border border-btn-line bg-panel p-0 text-ink"
    >
      <div className="flex flex-col gap-4 p-5">
        <div className="flex items-center gap-2">
          <h2 id="picker-h" className="m-0 flex-grow text-base font-semibold">
            {m.picker_title()}
          </h2>
          <Button size="sm" onClick={() => dialog.current?.close()}>
            {m.common_close()}
          </Button>
        </div>
        {note ? (
          <div className="text-xs text-muted">{note}</div>
        ) : (
          <div className="truncate font-mono text-xs text-muted">{item?.sourcePath.split("/").at(-1)}</div>
        )}
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setSubmitted(q.trim());
          }}
        >
          <label htmlFor="picker-q" className="sr-only">
            {m.picker_query()}
          </label>
          <input
            id="picker-q"
            type="search"
            spellCheck={false}
            autoComplete="off"
            className={cx(inputClass, "flex-grow basis-48")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <Select aria-label={m.picker_kind()} value={kind} onChange={(e) => setKind(e.target.value as "movie" | "series" | "album")}>
            {/* A music file gets an album, a video a movie or series: the job's source has only the one. */}
            {parsed?.kind.value === "track" ? (
              <option value="album">{m.common_albumOne()}</option>
            ) : (
              <>
                <option value="series">{m.common_seriesOne()}</option>
                <option value="movie">{m.common_movieOne()}</option>
              </>
            )}
          </Select>
          <Button type="submit" variant="accent">
            {m.common_search()}
          </Button>
        </form>
        <ErrorNote error={results.error ?? error} />
        <ul
          className="m-0 flex max-h-[min(420px,50vh)] list-none flex-col gap-1 overflow-auto overscroll-contain p-0"
          aria-busy={results.isFetching}
        >
          {results.isFetching && !list.length && (
            <li role="status" className="text-sm text-muted">
              {m.picker_searching()}
            </li>
          )}
          {!results.isFetching && !list.length && submitted && <li className="text-sm text-muted">{m.picker_none()}</li>}
          {list.map((c) => (
            <li key={`${c.provider}-${c.id}`}>
              <button
                type="button"
                disabled={busy !== null}
                onClick={async () => {
                  setBusy(c.id);
                  setError(null);
                  try {
                    await onPick(c, remember);
                    dialog.current?.close();
                  } catch (e) {
                    setError(e);
                  } finally {
                    setBusy(null);
                  }
                }}
                className={cx(
                  "flex w-full cursor-pointer items-center gap-3 rounded-lg border border-transparent bg-transparent p-2 text-left text-ink hover:border-line-hover hover:bg-hover",
                  match?.best?.id === c.id && "border-line-3",
                )}
              >
                <Poster title={c.title} src={c.poster} />
                <div className="flex min-w-0 flex-grow flex-col gap-1">
                  <div className="text-sm font-semibold">
                    {c.title} {c.year ? <span className="font-normal text-muted">({c.year})</span> : null}
                  </div>
                  <div className="text-xs text-muted">
                    {c.provider.toUpperCase()} {c.id}
                    {c.originalTitle ? ` · ${c.originalTitle}` : ""}
                    {c.episodeCount ? m.picker_episodes({ n: c.episodeCount }) : ""}
                    {c.trackCount ? m.picker_tracks({ n: c.trackCount }) : ""}
                    {c.artist ? ` · ${c.artist}` : ""}
                    {match?.best?.id === c.id ? m.picker_current() : ""}
                  </div>
                </div>
                {busy === c.id && <span className="text-xs text-muted">…</span>}
              </button>
            </li>
          ))}
        </ul>
        <label className="flex items-center gap-2 text-[13px] text-soft">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          {m.picker_remember({ title: parsed?.title ? `${parsed.title}${parsed.year ? ` (${parsed.year})` : ""}` : m.picker_thisTitle() })}
        </label>
      </div>
    </dialog>
  );
}
