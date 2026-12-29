import type { MediaCandidate, Parsed } from "@namarr/core/types";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { searchProvider } from "~/functions/jobs.functions";
import * as m from "~/paraglide/messages";
import { cx, ErrorNote, inputClass, Poster, Select } from "../ui";

export type Kind = "movie" | "series" | "album";

type Props = {
  jobId: number;
  /** What the first file's name says: the query and the kind to start with. */
  parsed?: Parsed;
  current?: MediaCandidate;
  /** What the matcher considered already. */
  alternatives?: MediaCandidate[];
  onPick: (candidate: MediaCandidate, remember: boolean) => Promise<unknown>;
  autoFocus?: boolean;
};

/** A hit: poster, title and what tells it from the others. */
export function Hit({
  candidate: c,
  on,
  note,
  busy,
  onClick,
}: {
  candidate: MediaCandidate;
  on?: boolean;
  note?: string;
  busy?: boolean;
  onClick: () => void;
}) {
  const details = [
    c.year,
    c.artist,
    c.episodeCount ? m.rename_episodes({ n: String(c.episodeCount), count: c.episodeCount }) : "",
    c.trackCount ? m.rename_songs({ n: String(c.trackCount), count: c.trackCount }) : "",
    c.provider.toUpperCase(),
    note,
  ].filter(Boolean);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onClick}
      className={cx(
        "flex min-w-0 flex-[1_1_13rem] cursor-pointer items-center gap-3 rounded-[10px] border bg-panel-2 p-2.5 text-left text-ink hover:border-accent disabled:opacity-60",
        on ? "border-accent" : "border-line-2",
      )}
    >
      <Poster title={c.title} src={c.poster} />
      <span className="min-w-0">
        <span className="block text-sm font-medium [overflow-wrap:anywhere]">{c.title}</span>
        <span className="block text-xs text-muted">{details.join(", ")}</span>
      </span>
    </button>
  );
}

/** The search for another title, inside its group: no dialog, the files stay in sight. */
export function TitleSearch({ jobId, parsed, current, alternatives = [], onPick, autoFocus }: Props) {
  const music = parsed?.kind.value === "track";
  const [q, setQ] = useState(parsed?.title ?? current?.title ?? "");
  const [submitted, setSubmitted] = useState(q);
  const [kind, setKind] = useState<Kind>(music ? "album" : (current?.kind ?? (parsed?.kind.value === "movie" ? "movie" : "series")));
  // Off unless asked for: a remembered decision changes every later file with this title
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);
  // While typing: one request when the typing pauses, not one per letter
  useEffect(() => {
    const t = setTimeout(() => setSubmitted(q.trim()), 500);
    return () => clearTimeout(t);
  }, [q]);
  const results = useQuery({
    queryKey: ["search", kind, submitted, jobId],
    queryFn: () => searchProvider({ data: { q: submitted, kind, jobId } }),
    enabled: Boolean(submitted),
  });
  const known = [current, ...alternatives].filter((c): c is MediaCandidate => c?.kind === kind);
  const seen = new Set(known.map((c) => c.id));
  const hits = [...known, ...(results.data ?? []).filter((c) => !seen.has(c.id))].slice(0, 12);

  const pick = async (c: MediaCandidate) => {
    setBusy(true);
    setError(null);
    try {
      await onPick(c, remember);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2.5">
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSubmitted(q.trim());
        }}
      >
        <input
          ref={input}
          type="search"
          aria-label={m.picker_query()}
          spellCheck={false}
          autoComplete="off"
          className={cx(inputClass, "h-11 flex-[1_1_16rem] text-sm")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Select aria-label={m.picker_kind()} className="h-11" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
          {music ? (
            <option value="album">{m.common_albumOne()}</option>
          ) : (
            <>
              <option value="series">{m.common_seriesOne()}</option>
              <option value="movie">{m.common_movieOne()}</option>
            </>
          )}
        </Select>
      </form>
      <ErrorNote error={results.error ?? error} />
      <div className="flex max-h-[min(360px,50vh)] flex-wrap gap-2.5 overflow-auto overscroll-contain" aria-busy={results.isFetching}>
        {hits.map((c) => (
          <Hit
            key={`${c.provider}-${c.id}`}
            candidate={c}
            on={current?.id === c.id}
            note={current?.id === c.id ? m.rename_chosenNow() : undefined}
            busy={busy}
            onClick={() => void pick(c)}
          />
        ))}
        {!hits.length && (
          <p role="status" className="m-0 text-sm text-muted">
            {results.isFetching ? m.picker_searching() : m.picker_none()}
          </p>
        )}
      </div>
      <label className="flex min-h-11 items-center gap-2 text-[13px] text-soft">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        {m.rename_remember()}
      </label>
    </div>
  );
}
