/**
 * The tab "Sort out": the reasons per film and season, filters, the pass through the films and the overview of what was
 * chosen. Choosing changes no file; deleting goes through the preview.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { Deleted, Kept, MAX, nameOf, People, ROW } from "~/components/LibraryGone";
import { SortNotes } from "~/components/SortNotes";
import { SortPass } from "~/components/SortPass";
import { SortRules } from "~/components/SortRules";
import { Button, buttonClass, cx, ErrorNote, Panel, Poster, Select, segmentClass, segmentGroupClass } from "~/components/ui";
import { getSortOut, goOnWithoutServer } from "~/functions/sortout.functions";
import { localeOf } from "~/lib/i18n";
import { compareItems, FILTERS, type Filter, type Reason, SORTS, type Sort } from "~/lib/sortout";
import { useChoices } from "~/lib/sortout-choices";
import { sizeText, useReasonText } from "~/lib/sortout-text";
import * as m from "~/paraglide/messages";
import type { SortItem, SortOverview } from "~/server/sortout.server";

const SHOWN = 100;
const SIZES_GB = [5, 10, 20, 40];

const hasReason = (i: SortItem, filter: Filter) =>
  filter === "all" ||
  (filter === "differ"
    ? i.opinion === "differ"
    : // Critics who find it weak belong to "badly rated"
      i.reasons.some((r) => r.kind === (filter as Reason["kind"]) || (filter === "rating" && r.kind === "critics")));

export function SortOut({ filter, onFilter }: { filter: Filter; onFilter: (next: Filter) => void }) {
  const qc = useQueryClient();
  // For the one request the button asks for, not for every one after it
  const fresh = useRef(false);
  const { data, error, isFetching } = useQuery({
    queryKey: ["sortout"],
    queryFn: () => {
      const asked = fresh.current;
      fresh.current = false;
      return getSortOut({ data: { fresh: asked } });
    },
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    refetchInterval: (q) => {
      const d = q.state.data;
      if (!d || "error" in d) return false;
      // Genres of thousands of films take minutes: no reason to send everything again every few seconds
      return d.ratings.busy ? 10_000 : d.critics?.busy ? 30_000 : d.info.busy ? 60_000 : false;
    },
  });
  const ask = () => {
    fresh.current = true;
    void qc.invalidateQueries({ queryKey: ["sortout"] });
  };

  if (error) return <ErrorNote error={error} onRetry={ask} />;
  if (!data) return <p className="m-0 text-sm text-muted">{m.gone_asking()}</p>;
  if ("error" in data) return <ErrorNote error={data.error} onRetry={ask} />;
  return <Loaded data={data} filter={filter} onFilter={onFilter} onAsk={ask} asking={isFetching} />;
}

function Loaded({
  data,
  filter: asked,
  onFilter,
  onAsk,
  asking,
}: {
  data: SortOverview;
  filter: Filter;
  onFilter: (next: Filter) => void;
  onAsk: () => void;
  asking: boolean;
}) {
  const locale = localeOf();
  const reasonText = useReasonText();
  // The address may still name the filter after critics were turned off
  const filter = asked === "differ" && !data.critics ? "all" : asked;
  const ids = { genre: useId(), years: useId(), size: useId() };
  const [genre, setGenre] = useState("");
  const [decade, setDecade] = useState("");
  const [minGb, setMinGb] = useState("");
  const [sort, setSort] = useState<Sort>("reasons");
  const [more, setMore] = useState(SHOWN);
  const [passing, setPassing] = useState(false);
  const [overview, setOverview] = useState(false);
  const [reviewing, setReviewing] = useState<string[]>();
  const [narrowing, setNarrowing] = useState(false);
  const { choose, error } = useChoices();
  const qc = useQueryClient();
  const goOn = useMutation({ mutationFn: () => goOnWithoutServer(), onSuccess: () => qc.invalidateQueries({ queryKey: ["sortout"] }) });
  // Open as long as there is something to set up, folded once it is done
  const unset =
    data.unchosen ||
    data.stale ||
    data.newUsers.length > 0 ||
    Boolean(data.ratings.error) ||
    Boolean(data.critics?.error) ||
    (!data.configured && !data.ratings.enabled);
  const [setup, setSetup] = useState(unset);
  const [wasUnset, setWasUnset] = useState(unset);
  if (wasUnset !== unset) {
    setWasUnset(unset);
    setSetup(unset);
  }

  const view = `${filter} ${genre} ${decade} ${minGb} ${sort}`;
  const [shownView, setShownView] = useState(view);
  if (shownView !== view) {
    setShownView(view);
    setMore(SHOWN);
  }

  const narrowed = data.items.filter(
    (i) =>
      (!genre || i.genres.includes(genre)) &&
      (!decade || (i.year !== null && Math.floor(i.year / 10) * 10 === Number(decade))) &&
      (!minGb || i.size >= Number(minGb) * 1e9),
  );
  const order = compareItems(sort, filter === "rating");
  // What is chosen without a reason (any more) stays in sight under "all"
  const listed = narrowed.filter((i) => hasReason(i, filter) && i.choice !== "keep").sort(order);
  const films = narrowed.filter((i) => i.kind === "movie" && hasReason(i, filter)).sort(order);
  const chosen = data.items.filter((i) => i.choice === "go").sort(compareItems("size"));
  const open = films.filter((i) => i.choice !== "keep" && i.choice !== "go");
  const genres = [...new Set(data.items.flatMap((i) => i.genres))].sort((a, b) => a.localeCompare(b, locale));
  const decades = [...new Set(data.items.flatMap((i) => (i.year === null ? [] : [Math.floor(i.year / 10) * 10])))].sort((a, b) => b - a);
  const bytes = (some: SortItem[]) => some.reduce((n, i) => n + i.size, 0);

  const NAMES: Record<Filter, string> = {
    all: m.sort_filterAll(),
    rating: m.sort_filterRating(),
    never: m.gone_never(),
    long: m.sort_filterLong(),
    givenUp: m.sort_filterGivenUp(),
    differ: m.sort_filterDiffer(),
  };
  const SORT_NAMES: Record<Sort, string> = { reasons: m.sort_byReasons(), rating: m.sort_byRating(), size: m.sort_bySize() };

  return (
    <div className="flex flex-col gap-5">
      {films.length > 0 && (
        <Button
          variant={chosen.length ? "ghost" : "accent"}
          className="self-start"
          disabled={!open.length}
          onClick={() => setPassing(true)}
        >
          {m.sort_pass({ n: open.length })}
        </Button>
      )}
      {data.serverGone && (
        <Panel className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px] sm:px-5">
          <span className="min-w-0 flex-grow basis-64 text-danger">{m.sort_serverGone()}</span>
          <Button size="sm" disabled={goOn.isPending} onClick={() => goOn.mutate()}>
            {m.sort_goOnWithout()}
          </Button>
          <ErrorNote error={goOn.error} />
        </Panel>
      )}
      {!data.configured && !data.serverGone && (
        <Panel className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px] text-muted sm:px-5">
          <span className="min-w-0 flex-grow basis-64">{m.sort_noServer()}</span>
          <Link to="/settings" search={{ tab: "refresh" }} className={buttonClass({ size: "sm" })}>
            {m.gone_setupLink()}
          </Link>
        </Panel>
      )}
      <details open={setup} onToggle={(e) => setSetup(e.currentTarget.open)} className="group">
        <summary className="cursor-pointer py-1 text-sm font-semibold pointer-coarse:py-3">{m.sort_setup()}</summary>
        <div className="mt-3 flex flex-col gap-5">
          {data.configured && <People data={data} asking={asking} />}
          <SortRules data={data} />
        </div>
      </details>

      <div className="flex flex-wrap items-center gap-2.5">
        <div role="group" aria-label={m.sort_filters()} className={cx(segmentGroupClass(), "flex-wrap")}>
          {FILTERS.filter((f) => f !== "differ" || data.critics).map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => onFilter(f)} className={segmentClass(filter === f)}>
              {NAMES[f]}
              <span className="ml-1.5 font-mono text-[11px] opacity-75">
                {narrowed.filter((i) => hasReason(i, f) && i.choice !== "keep" && i.reasons.length).length}
              </span>
            </button>
          ))}
        </div>
        {data.configured && (
          <Button variant="ghost" size="sm" className="sm:ml-auto" disabled={asking} onClick={onAsk}>
            {asking ? m.gone_asking() : m.gone_refresh()}
          </Button>
        )}
      </div>
      <Button size="sm" className="self-start sm:hidden" aria-expanded={narrowing} onClick={() => setNarrowing(!narrowing)}>
        {m.sort_narrow()}
      </Button>
      <div className={cx("flex-wrap items-center gap-2.5 sm:flex", narrowing ? "flex" : "hidden")}>
        <Select id={ids.genre} aria-label={m.sort_genre()} value={genre} onChange={(e) => setGenre(e.target.value)}>
          <option value="">{m.sort_genreAny()}</option>
          {genres.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </Select>
        <Select id={ids.years} aria-label={m.sort_year()} value={decade} onChange={(e) => setDecade(e.target.value)}>
          <option value="">{m.sort_yearAny()}</option>
          {decades.map((d) => (
            <option key={d} value={d}>
              {m.sort_decade({ from: d, to: d + 9 })}
            </option>
          ))}
        </Select>
        <Select id={ids.size} aria-label={m.sort_size()} value={minGb} onChange={(e) => setMinGb(e.target.value)}>
          <option value="">{m.sort_sizeAny()}</option>
          {SIZES_GB.map((n) => (
            <option key={n} value={n}>
              {m.sort_sizeFrom({ n })}
            </option>
          ))}
        </Select>
        <div role="group" aria-label={m.library_sortLabel()} className={cx(segmentGroupClass(), "flex-wrap sm:ml-auto")}>
          {SORTS.map((s) => (
            <button key={s} type="button" aria-pressed={sort === s} onClick={() => setSort(s)} className={segmentClass(sort === s)}>
              {SORT_NAMES[s]}
            </button>
          ))}
        </div>
      </div>

      <Deleted reviewing={reviewing} onClose={() => setReviewing(undefined)} />

      <Panel className="flex flex-col">
        <div className="flex flex-wrap items-center gap-3 px-4 py-4 sm:px-5">
          <div className="flex min-w-0 flex-grow basis-64 flex-col gap-1">
            <h2 className="m-0 text-base font-semibold">
              <span aria-live="polite">{m.gone_total({ n: listed.length, size: sizeText(bytes(listed)) })}</span>
            </h2>
            <span className="text-[13px] text-muted">{m.sort_protected()}</span>
            {data.plex && <span className="text-[13px] text-muted">{m.gone_plex()}</span>}
            {data.neverOff && <span className="text-[13px] text-accent">{m.gone_neverOff()}</span>}
            {data.unmatched > 0 && <span className="text-[13px] text-accent">{m.gone_unmatched({ n: data.unmatched })}</span>}
            {data.unmatched > 0 && new Set(data.users.filter((u) => u.chosen).map((u) => u.server)).size > 1 && (
              <span className="text-[13px] text-accent">{m.gone_manyServers()}</span>
            )}
            {data.heldBack > 0 && <span className="text-[13px] text-accent">{m.sort_heldBack({ n: data.heldBack })}</span>}
          </div>
        </div>
        <ErrorNote error={error} />
        {listed.length === 0 ? (
          <p className="m-0 border-t border-row px-4 py-4 text-[13px] text-muted sm:px-5">
            {data.serverGone
              ? m.sort_serverGone()
              : data.unchosen || data.stale || (data.configured && !data.users.some((u) => u.chosen))
                ? m.sort_needPeople()
                : m.sort_empty()}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col border-t border-row p-0">
            {listed.slice(0, more).map((i) => (
              <li key={i.key} className={ROW}>
                <label className="flex min-h-8 min-w-0 flex-1 basis-60 items-center gap-3 pointer-coarse:min-h-11">
                  <input
                    type="checkbox"
                    aria-label={m.sort_goOf({ name: nameOf(i) })}
                    checked={i.choice === "go"}
                    onChange={(e) => choose.mutate({ key: i.key, choice: e.target.checked ? "go" : null, mark: i.mark })}
                  />
                  <Poster title={i.title} src={i.poster ?? undefined} size="md" />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm font-medium text-strong [overflow-wrap:anywhere]">{nameOf(i)}</span>
                    <span className="text-xs text-muted">{reasonText.line(i, data)}</span>
                    <SortNotes item={i} />
                  </span>
                </label>
                <Button
                  size="sm"
                  className="ml-auto"
                  aria-label={m.gone_keepOf({ name: nameOf(i) })}
                  onClick={() => choose.mutate({ key: i.key, choice: "keep" })}
                >
                  {m.gone_keep()}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {listed.length > more && (
          <div className="border-t border-row px-4 py-3 sm:px-5">
            <Button size="sm" onClick={() => setMore(more + SHOWN)}>
              {m.gone_more()}
            </Button>
          </div>
        )}
      </Panel>

      {data.cannotTell.length > 0 && <CannotTell data={data} />}

      {chosen.length > 0 && (
        <div className="sticky bottom-3 z-10 flex flex-wrap items-center gap-3 rounded-xl border border-btn-line bg-panel-2 px-4 py-3 shadow-md max-md:bottom-20">
          <span role="status" className="min-w-0 flex-grow text-sm text-ink">
            {m.sort_chosen({ n: chosen.length, size: sizeText(bytes(chosen)) })}
          </span>
          <Button variant="accent" onClick={() => setOverview(true)}>
            {m.sort_overview()}
          </Button>
        </div>
      )}

      <Kept />

      {passing && <SortPass data={data} films={films} onClose={() => setPassing(false)} />}
      {overview && (
        <Chosen
          data={data}
          items={chosen}
          onClose={() => setOverview(false)}
          onReview={(keys) => {
            setOverview(false);
            setReviewing(keys);
          }}
        />
      )}
    </div>
  );
}

function CannotTell({ data }: { data: SortOverview }) {
  const [more, setMore] = useState(SHOWN);
  const WHY = { noId: m.sort_noId, noRating: m.sort_noRating, fewVotes: m.sort_fewVotes };
  return (
    <Panel>
      <details>
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold sm:px-5 pointer-coarse:py-4">
          {m.sort_cannotTell({ n: data.cannotTell.length })}
        </summary>
        <ul className="m-0 flex max-h-[420px] list-none flex-col overflow-y-auto border-t border-row p-0">
          {data.cannotTell.slice(0, more).map((c) => (
            <li key={c.key} className={ROW}>
              <span className="min-w-0 flex-grow text-sm [overflow-wrap:anywhere]">{nameOf({ ...c, season: null })}</span>
              <span className="text-xs text-muted">{WHY[c.why]()}</span>
              <span className="font-mono text-xs text-soft">{sizeText(c.size)}</span>
            </li>
          ))}
        </ul>
        {data.cannotTell.length > more && (
          <div className="border-t border-row px-4 py-3 sm:px-5">
            <Button size="sm" onClick={() => setMore(more + SHOWN)}>
              {m.gone_more()}
            </Button>
          </div>
        )}
      </details>
    </Panel>
  );
}

/** Everything chosen, in one place, before the preview of the files. */
function Chosen({
  data,
  items,
  onClose,
  onReview,
}: {
  data: SortOverview;
  items: SortItem[];
  onClose: () => void;
  onReview: (keys: string[]) => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const reasonText = useReasonText();
  const { choose, error } = useChoices();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const bytes = items.reduce((n, i) => n + i.size, 0);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-h`}
      onClose={onClose}
      className="m-auto max-h-[calc(100dvh-32px)] w-[min(720px,calc(100vw-24px))] overflow-hidden rounded-[14px] border border-btn-line bg-panel p-0 text-ink open:flex open:flex-col"
    >
      <h2 id={`${id}-h`} className="m-0 border-b border-row px-5 py-4 text-lg font-semibold">
        {m.sort_overviewTitle()}
      </h2>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling list is reached by keyboard */}
      <div className="flex min-h-0 flex-col overflow-y-auto" tabIndex={0}>
        <ErrorNote error={error} />
        <ul className="m-0 flex list-none flex-col p-0">
          {items.map((i) => (
            <li key={i.key} className={ROW}>
              <span className="flex min-w-0 flex-1 basis-56 flex-col">
                <span className="text-sm font-medium text-strong [overflow-wrap:anywhere]">{nameOf(i)}</span>
                <span className="text-xs text-muted">{reasonText.line(i, data)}</span>
                <SortNotes item={i} />
              </span>
              <Button
                size="sm"
                className="ml-auto"
                aria-label={m.sort_takeOutOf({ name: nameOf(i) })}
                onClick={() => choose.mutate({ key: i.key, choice: null })}
              >
                {m.sort_takeOut()}
              </Button>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-row px-5 py-4">
        <span role="status" className="min-w-0 flex-grow text-[13px] text-muted">
          {m.sort_chosen({ n: items.length, size: sizeText(bytes) })}
          {items.length > MAX && ` · ${m.sort_firstOnly({ n: MAX })}`}
        </span>
        <Button onClick={() => dialog.current?.close()}>{m.common_cancel()}</Button>
        <Button variant="accent" disabled={!items.length} onClick={() => onReview(items.slice(0, MAX).map((i) => i.key))}>
          {m.gone_review()}
        </Button>
      </div>
    </dialog>
  );
}
