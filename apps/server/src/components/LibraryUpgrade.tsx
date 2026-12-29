// The roles repeat what the elements mean: stacked on a narrow screen they are no table boxes any more, and some
// browsers then forget it
// biome-ignore-all lint/a11y/noRedundantRoles: see above
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { type Arrival, UpgradeArrivals, useArrivals } from "~/components/UpgradeArrivals";
import { languagesText, type Target, UpgradeReleases } from "~/components/UpgradeReleases";
import { UpgradeReplaced, useReplacements } from "~/components/UpgradeReplaced";
import {
  Button,
  buttonClass,
  cx,
  ErrorNote,
  inputClass,
  Panel,
  Poster,
  Select,
  StatusNote,
  segmentClass,
  segmentGroupClass,
} from "~/components/ui";
import { getUpgradeEpisodes, getUpgradeList, keepAsIsFn, searchUpgradeFn } from "~/functions/upgrade.functions";
import { num } from "~/lib/format";
import { localeOf } from "~/lib/i18n";
import { languageName } from "~/lib/library-health";
import { formatBytes } from "~/lib/transfer";
import {
  DEFAULT_SORT,
  type Direction,
  firstDirection,
  KINDS,
  type Kind,
  type Reason,
  THRESHOLDS,
  type Threshold,
  UPGRADE_PAGE,
  type UpgradeSearch,
  type UpgradeSort,
} from "~/lib/upgrade";
import * as m from "~/paraglide/messages";

type List = Awaited<ReturnType<typeof getUpgradeList>>;
type Row = List["rows"][number];
type Episode = Awaited<ReturnType<typeof getUpgradeEpisodes>>[number];

const two = (n: number) => String(n).padStart(2, "0");
const resolutionName = (r: string) => (r === "2160p" ? "4K" : r);
/** In the order of the filter: what is asked most first. */
const FILTERED: Reason[] = ["resolution", "language", "compressed", "cam", "damaged"];

const ORDERS: Record<UpgradeSort, Record<Direction, () => string>> = {
  name: { asc: m.upgrade_orderNameAsc, desc: m.upgrade_orderNameDesc },
  why: { asc: m.upgrade_orderWhyAsc, desc: m.upgrade_orderWhyDesc },
  quality: { asc: m.upgrade_orderQualityAsc, desc: m.upgrade_orderQualityDesc },
  size: { asc: m.upgrade_orderSizeAsc, desc: m.upgrade_orderSizeDesc },
  imdb: { asc: m.upgrade_orderImdbAsc, desc: m.upgrade_orderImdbDesc },
};

const countText = (kind: Kind, n: number, locale: string) =>
  kind === "movie"
    ? n === 1
      ? m.upgrade_headFilm()
      : m.upgrade_headFilms({ n: num(n, locale) })
    : n === 1
      ? m.upgrade_headSeason()
      : m.upgrade_headSeasons({ n: num(n, locale) });

const episodesText = (n: number) => (n === 1 ? m.upgrade_oneEpisode() : m.upgrade_episodes({ n }));

/** What a row stands under: a narrow panel stacks the cells instead of scrolling sideways. */
const CELL = "px-3 py-2.5 align-middle sm:px-4 @max-4xl:block @max-4xl:px-4 @max-4xl:py-1";
const ROW = "border-b border-row @max-4xl:flex @max-4xl:flex-wrap @max-4xl:items-baseline @max-4xl:py-2";

/** The name of a column, in front of its value where there is no head above it. */
const Stacked = ({ label }: { label: string }) => (
  <span aria-hidden="true" className="mr-1 text-xs text-dim @4xl:hidden">
    {label}
  </span>
);

const linkButton = "min-h-11 cursor-pointer border-0 bg-transparent p-0 text-[13px] font-medium";

export function LibraryUpgrade({ search, onChange }: { search: UpgradeSearch; onChange: (next: Partial<UpgradeSearch>) => void }) {
  const qc = useQueryClient();
  const locale = localeOf();
  const [limit, setLimit] = useState(UPGRADE_PAGE);
  const { below = "1080p", wanted: chosen, reason, q, kind: asked, sort = DEFAULT_SORT, dir: way, kept } = search;
  const dir = way ?? firstDirection(sort);
  const params = { below, wanted: chosen, reason, q, kind: asked, sort, dir, kept, limit };
  const list = useQuery({
    queryKey: ["library", "upgrade", "list", params],
    queryFn: () => getUpgradeList({ data: params }),
    // What is on the screen stays while the next answer is on its way
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (query.state.data?.inspecting ? 5000 : false),
  });
  const arrivals = useArrivals(chosen);
  const replacements = useReplacements();
  const [target, setTarget] = useState<Target>();
  const releases = useMutation({
    mutationFn: (t: Target) =>
      searchUpgradeFn({ data: { titleId: t.titleId, season: t.season, episode: t.episode, wanted: list.data!.wanted, below } }),
  });
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  // The one just left as it is, to say so with the way back
  const [left, setLeft] = useState<{ titleId: number; season: number | null; name: string; kind: Kind }>();
  // The button that was used goes away with its row: the focus stays at the head of the table
  const head = useRef<HTMLHeadingElement>(null);
  const keep = useMutation({
    mutationFn: (v: { titleId: number; season: number | null; kept: boolean; name: string; kind: Kind }) =>
      keepAsIsFn({ data: { titleId: v.titleId, season: v.season, kept: v.kept } }),
    onMutate: () => head.current?.focus(),
    onSuccess: async (_, v) => {
      setLeft(v.kept && !kept ? v : undefined);
      await qc.invalidateQueries({ queryKey: ["library", "upgrade"] });
    },
  });
  // Another list: what was open or said belongs to the one before
  const view = `${asked}|${kept}`;
  useEffect(() => {
    setTarget(undefined);
    setOpen(new Set());
    if (view) setLeft(undefined);
  }, [view]);

  // A button that is about to go away hands the focus to the head of the table, after a dialog has given it back
  const focusHead = () => setTimeout(() => head.current?.focus(), 0);

  const data = list.data;
  if (!data)
    return (
      <Panel className="px-5 py-4 text-[13px] text-muted">{list.error ? <ErrorNote error={list.error} /> : m.upgrade_reading()}</Panel>
    );

  const { wanted, kind } = data;
  const language = languageName(wanted, locale);
  const reasonName = (r: Reason) =>
    ({
      resolution: () => m.upgrade_reasonResolution({ resolution: resolutionName(below) }),
      language: () => m.upgrade_reasonLanguage({ language }),
      compressed: m.upgrade_reasonCompressed,
      cam: m.upgrade_reasonCam,
      damaged: m.upgrade_reasonDamaged,
    })[r]();
  /** For a season, which episodes are damaged. */
  const whyText = (row: Row, r: Reason) =>
    r !== "damaged" || row.season === null || !row.damaged.length
      ? reasonName(r)
      : row.damaged.length === 1
        ? m.upgrade_episodeBroken({ episode: row.damaged[0]! })
        : m.upgrade_episodesBroken({ n: row.damaged.length });
  const why = (reasons: Reason[], text: (r: Reason) => string) =>
    reasons.map((r) => (
      <span key={r} className={cx("block text-[13px]", r === "damaged" || r === "cam" ? "text-danger" : "text-accent")}>
        {text(r)}
      </span>
    ));

  const languages = [...new Set([wanted, ...data.languages])].sort((a, b) =>
    languageName(a, locale).localeCompare(languageName(b, locale), locale),
  );
  const loading = (titleId: number, season: number | null, episode?: number): Arrival | undefined =>
    arrivals.data?.find(
      (a) =>
        a.titleId === titleId &&
        (season === null || a.season === season) &&
        a.episode === episode &&
        (a.state === "reading" || (a.state === "loading" && !a.failed && !a.gone)),
    );
  const loadingText = (a: Arrival) =>
    a.state === "loading"
      ? a.progress === null
        ? m.upgrade_waiting()
        : m.upgrade_waitingPercent({ percent: Math.round(a.progress) })
      : m.upgrade_reading();

  const searchButton = (t: Target) => {
    const shown = target?.key === t.key;
    return (
      <Button
        size="sm"
        aria-expanded={shown}
        aria-label={m.upgrade_findBetter({ name: t.label })}
        disabled={releases.isPending && !shown}
        className={shown ? "!border-dim" : undefined}
        onClick={() => {
          if (shown) return setTarget(undefined);
          setTarget(t);
          releases.mutate(t);
        }}
      >
        {shown ? m.upgrade_fold() : m.upgrade_find()}
      </Button>
    );
  };
  const releasesRow = (key: string) =>
    target?.key === key && (
      <tr role="row" className="border-b border-row bg-panel-2/50 @max-4xl:block">
        <td role="cell" colSpan={6} className="p-0 @max-4xl:block">
          <UpgradeReleases
            key={key}
            target={target}
            search={releases}
            wanted={wanted}
            onLoaded={() => {
              setTarget(undefined);
              head.current?.focus();
            }}
          />
        </td>
      </tr>
    );

  const quality = (have: Row["have"]) => (
    <>
      <span className="block font-medium text-strong">{have.resolutions.map(resolutionName).join(" / ") || "–"}</span>
      <span className="block text-[13px] text-muted">
        {[have.sources.join(" / "), languagesText(have.languages, locale)].filter(Boolean).join(" · ")}
      </span>
    </>
  );

  const episodeRows = (row: Row, key: string) => (
    <Episodes
      key={`episodes-${key}`}
      of={{ titleId: row.titleId, season: row.season!, below, wanted, reason: kept ? undefined : reason, kept }}
      render={(ep) => {
        const code = `S${two(row.season!)}E${two(ep.episode)}`;
        const episodeKey = `${key}-${ep.episode}`;
        const coming = loading(row.titleId, row.season, ep.episode);
        const label = `${row.title} ${code}`;
        return (
          <Fragment key={ep.episode}>
            <tr role="row" className={cx(ROW, "bg-panel-2/30")}>
              <th role="rowheader" scope="row" className={cx(CELL, "text-left font-normal text-ink @4xl:pl-20 @max-4xl:w-full")}>
                {m.upgrade_episodeName({ episode: ep.episode })}
              </th>
              <td role="cell" className={cx(CELL, "@max-4xl:w-full")}>
                {why(ep.reasons, reasonName)}
              </td>
              <td role="cell" className={CELL}>
                {quality(ep.have)}
              </td>
              <td role="cell" className={cx(CELL, "text-right whitespace-nowrap text-soft")}>
                {formatBytes(ep.have.size, locale)}
              </td>
              <td role="cell" className={cx(CELL, "@max-4xl:hidden")} />
              <td role="cell" className={cx(CELL, "text-right @max-4xl:w-full @max-4xl:text-left")}>
                {coming ? (
                  <span className="text-[13px] text-info">{loadingText(coming)}</span>
                ) : (
                  !kept &&
                  data.quasarrConfigured &&
                  row.searchable &&
                  searchButton({
                    key: episodeKey,
                    label,
                    titleId: row.titleId,
                    category: "tv",
                    season: row.season!,
                    episode: ep.episode,
                  })
                )}
              </td>
            </tr>
            {releasesRow(episodeKey)}
          </Fragment>
        );
      }}
    />
  );

  const tableRow = (row: Row) => {
    const key = `${row.titleId}-${row.season ?? "film"}`;
    const name = row.year ? `${row.title} (${row.year})` : row.title;
    const short = row.season === null ? row.title : `${row.title} · ${m.upgrade_season({ season: row.season })}`;
    const full = row.season === null ? name : `${row.title}, ${m.upgrade_season({ season: row.season })}`;
    const unfolded = open.has(key);
    const coming = loading(row.titleId, row.season);
    const { episodes } = row;
    const sub =
      row.season === null
        ? (row.year ?? "")
        : !episodes?.affected || episodes.affected === episodes.total
          ? m.upgrade_seasonAll({ season: row.season, episodes: episodesText(episodes?.total ?? 0) })
          : m.upgrade_seasonSome({ season: row.season, affected: episodes.affected, total: episodes.total });
    const fold = unfolded ? m.upgrade_hideEpisodes() : m.upgrade_showEpisodes();
    return (
      <Fragment key={key}>
        <tr role="row" className={cx(ROW, target?.key === key && "bg-panel-2/50")}>
          <th role="rowheader" scope="row" className={cx(CELL, "text-left font-normal @max-4xl:w-full")}>
            <span className="flex items-center gap-3">
              <Poster title={row.title} src={row.poster ?? undefined} />
              <span className="flex min-w-0 flex-col items-start">
                <Link
                  to="/library/$titleId"
                  params={{ titleId: String(row.titleId) }}
                  className="font-medium text-strong no-underline [overflow-wrap:anywhere] pointer-coarse:py-2"
                >
                  {row.title}
                </Link>
                <span className="text-[13px] text-muted">{sub}</span>
                {row.season !== null && row.have.files > 0 && (
                  <button
                    type="button"
                    aria-expanded={unfolded}
                    aria-label={m.upgrade_actionFor({ action: fold, name: short })}
                    onClick={() => setOpen(new Set(unfolded ? [...open].filter((o) => o !== key) : [...open, key]))}
                    className={cx(linkButton, "text-accent")}
                  >
                    {fold}
                  </button>
                )}
                {data.quasarrConfigured && !row.searchable && !kept && <span className="text-xs text-dim">{m.upgrade_noImdb()}</span>}
              </span>
            </span>
          </th>
          <td role="cell" className={cx(CELL, "@max-4xl:w-full")}>
            {row.reasons.length ? (
              why(row.reasons, (r) => whyText(row, r))
            ) : (
              <span className="text-[13px] text-muted">{row.have.files ? m.upgrade_fine() : m.upgrade_noFile()}</span>
            )}
          </td>
          <td role="cell" className={CELL}>
            {quality(row.have)}
          </td>
          <td role="cell" className={cx(CELL, "text-right whitespace-nowrap text-soft")}>
            {row.have.files ? formatBytes(row.have.size, locale) : "–"}
          </td>
          <td role="cell" className={cx(CELL, "text-right font-semibold whitespace-nowrap")}>
            <Stacked label={m.upgrade_colImdb()} />
            {row.rating === undefined ? (
              <span className="font-normal text-muted">–</span>
            ) : (
              <span className={row.rating >= 7.5 ? "text-ok" : row.rating >= 6 ? "text-ink" : "text-danger"}>
                {new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(row.rating)}
              </span>
            )}
          </td>
          <td role="cell" className={cx(CELL, "text-right @max-4xl:w-full @max-4xl:text-left")}>
            <span className="flex flex-wrap items-center justify-end gap-x-3.5 gap-y-1 @max-4xl:justify-start @4xl:flex-nowrap">
              {kept ? (
                <Button
                  size="sm"
                  aria-label={m.upgrade_putBackName({ name: short })}
                  disabled={keep.isPending}
                  onClick={() => keep.mutate({ titleId: row.titleId, season: row.season, kept: false, name: full, kind })}
                >
                  {m.upgrade_putBack()}
                </Button>
              ) : coming ? (
                <span className="text-[13px] text-info">{loadingText(coming)}</span>
              ) : (
                <>
                  <button
                    type="button"
                    aria-label={m.upgrade_keepName({ name: short })}
                    disabled={keep.isPending}
                    onClick={() => keep.mutate({ titleId: row.titleId, season: row.season, kept: true, name: full, kind })}
                    className={cx(linkButton, "text-muted hover:text-strong")}
                  >
                    {m.upgrade_keep()}
                  </button>
                  {data.quasarrConfigured &&
                    row.searchable &&
                    searchButton({
                      key,
                      label: short,
                      titleId: row.titleId,
                      category: row.season === null ? "movies" : "tv",
                      season: row.season ?? undefined,
                    })}
                </>
              )}
            </span>
          </td>
        </tr>
        {releasesRow(key)}
        {unfolded && episodeRows(row, key)}
      </Fragment>
    );
  };

  const column = (of: UpgradeSort, label: string, right = false) => {
    const on = sort === of;
    return (
      <th
        role="columnheader"
        scope="col"
        aria-sort={on ? (dir === "asc" ? "ascending" : "descending") : "none"}
        className={cx("border-b border-line-2 p-0 @max-4xl:block @max-4xl:border-b-0", WIDTHS[of])}
      >
        <button
          type="button"
          onClick={() => {
            const next = on ? (dir === "asc" ? "desc" : "asc") : firstDirection(of);
            // The way it opens is not spelled out in the address
            onChange({ sort: of === DEFAULT_SORT ? undefined : of, dir: next === firstDirection(of) ? undefined : next });
          }}
          className={cx(
            "min-h-11 w-full cursor-pointer border-0 px-3 text-[13px] font-medium whitespace-nowrap sm:px-4 @max-4xl:rounded-lg @max-4xl:px-3",
            right ? "@4xl:text-right" : "text-left",
            on ? "bg-accent/10 text-accent" : "bg-transparent text-muted hover:text-strong",
          )}
        >
          {label} <span aria-hidden="true">{on ? (dir === "asc" ? "↑" : "↓") : "↕"}</span>
        </button>
      </th>
    );
  };

  const total = countText(kind, data.total, locale);
  const heading = kept ? m.upgrade_headKept({ what: total }) : total;

  return (
    <div className="flex flex-col gap-4">
      {!data.quasarrConfigured && (
        <StatusNote>
          <span>{m.upgrade_noQuasarr()}</span>
          <Link to="/settings" search={{ tab: "quasarr" }} className={buttonClass({ variant: "accent", size: "sm" })}>
            {m.upgrade_connectQuasarr()}
          </Link>
        </StatusNote>
      )}
      <UpgradeReplaced list={replacements.list} onRemove={replacements.remove} onAct={focusHead} />
      <UpgradeArrivals wanted={chosen} onReplacing={replacements.add} onAct={focusHead} />

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5">
        <div role="group" aria-label={m.upgrade_kinds()} className={segmentGroupClass()}>
          {KINDS.map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              onClick={() => onChange({ kind: k, reason: undefined, kept: undefined })}
              className={segmentClass(kind === k)}
            >
              {k === "movie" ? m.upgrade_films() : m.upgrade_series()}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm text-soft">
          <span>{m.upgrade_wishStart()}</span>
          <Select aria-label={m.upgrade_below()} value={below} onChange={(e) => onChange({ below: e.target.value as Threshold })}>
            {THRESHOLDS.map((t) => (
              <option key={t} value={t}>
                {resolutionName(t)}
              </option>
            ))}
          </Select>
          <span>{m.upgrade_wishAudio()}</span>
          <Select aria-label={m.upgrade_language()} value={wanted} onChange={(e) => onChange({ wanted: e.target.value })}>
            {languages.map((l) => (
              <option key={l} value={l}>
                {languageName(l, locale)}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {!data.probeAvailable ? (
        <p className="m-0 text-[13px] text-accent">{m.upgrade_noProbe()}</p>
      ) : (
        data.unread > 0 && <p className="m-0 text-[13px] text-muted">{m.upgrade_unread({ n: num(data.unread, locale) })}</p>
      )}
      <ErrorNote error={list.error ?? keep.error} />

      <Panel className="@container">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
          <h2 ref={head} tabIndex={-1} aria-live="polite" className="m-0 text-lg font-semibold">
            {heading}
          </h2>
          <span className="flex-grow basis-40 text-[13px] text-muted">{ORDERS[sort][dir]()}</span>
          {(kept || data.keptCount > 0) && (
            <button type="button" onClick={() => onChange({ kept: kept ? undefined : true })} className={cx(linkButton, "text-accent")}>
              {kept ? m.upgrade_backToList() : m.upgrade_keptLink({ n: num(data.keptCount, locale) })}
            </button>
          )}
          {!kept && (
            <Select
              aria-label={m.upgrade_reason()}
              value={reason ?? ""}
              onChange={(e) => onChange({ reason: (e.target.value || undefined) as Reason | undefined })}
            >
              <option value="">{m.upgrade_reasonAny()}</option>
              {FILTERED.filter((r) => data.counts[r] > 0 || reason === r).map((r) => (
                <option key={r} value={r}>
                  {m.upgrade_reasonCount({ reason: reasonName(r), n: num(data.counts[r], locale) })}
                </option>
              ))}
            </Select>
          )}
          <SearchBox value={q} onChange={(q) => onChange({ q })} />
        </div>
        {kept && <p className="m-0 border-t border-row px-4 py-2 text-[13px] text-muted sm:px-5">{m.upgrade_keptNotSorted()}</p>}
        {!kept && left && left.kind === kind && (
          <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line bg-panel-2 px-4 py-2 sm:px-5">
            <span className="text-[13px] text-soft [overflow-wrap:anywhere]">{m.upgrade_justKept({ name: left.name })}</span>
            <button
              type="button"
              disabled={keep.isPending}
              onClick={() => keep.mutate({ ...left, kept: false })}
              className={cx(linkButton, "text-accent")}
            >
              {m.upgrade_undo()}
            </button>
          </div>
        )}
        {data.rows.length === 0 ? (
          <p className="m-0 border-t border-line px-4 py-4 text-[13px] text-muted sm:px-5">
            {kept ? m.upgrade_keptEmpty() : q || reason ? m.upgrade_emptyFiltered() : m.upgrade_empty()}
          </p>
        ) : (
          <table role="table" aria-label={m.upgrade_table()} className="w-full border-collapse text-sm @max-4xl:block">
            <thead role="rowgroup" className="@max-4xl:block">
              <tr
                role="row"
                className="border-t border-line @max-4xl:flex @max-4xl:flex-wrap @max-4xl:gap-1 @max-4xl:border-b @max-4xl:border-b-line-2 @max-4xl:px-1 @max-4xl:py-1"
              >
                {column("name", kind === "movie" ? m.upgrade_colFilm() : m.upgrade_colSeries())}
                {column("why", m.upgrade_colWhy())}
                {column("quality", m.upgrade_colQuality())}
                {column("size", m.upgrade_colSize(), true)}
                {column("imdb", m.upgrade_colImdb(), true)}
                <th role="columnheader" scope="col" className="border-b border-line-2 p-0 @max-4xl:hidden @4xl:w-60">
                  <span className="sr-only">{m.upgrade_colActions()}</span>
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup" className="@max-4xl:block">
              {data.rows.map(tableRow)}
            </tbody>
          </table>
        )}
        {data.total > data.rows.length && (
          <div className="px-4 py-3 sm:px-5">
            <Button onClick={() => setLimit(limit + UPGRADE_PAGE)}>
              {m.upgrade_more({ n: Math.min(UPGRADE_PAGE, data.total - data.rows.length) })}
            </Button>
          </div>
        )}
      </Panel>
    </div>
  );
}

const WIDTHS: Record<UpgradeSort, string> = {
  name: "",
  why: "@4xl:w-[18%]",
  quality: "@4xl:w-[14%]",
  size: "@4xl:w-[5.5rem]",
  imdb: "@4xl:w-[4.5rem]",
};

/** The episodes of a season that is unfolded, as rows of the same table: asked for then, not sent with the list. */
function Episodes(props: { of: Parameters<typeof getUpgradeEpisodes>[0]["data"]; render: (ep: Episode) => ReactNode }) {
  const list = useQuery({
    queryKey: ["library", "upgrade", "episodes", props.of],
    queryFn: () => getUpgradeEpisodes({ data: props.of }),
  });
  if (list.error)
    return (
      <tr role="row" className="@max-4xl:block">
        <td role="cell" colSpan={6} className="px-4 py-2 @max-4xl:block">
          <ErrorNote error={list.error} />
        </td>
      </tr>
    );
  return <>{list.data?.map(props.render)}</>;
}

/** Says what was typed once the typing pauses. */
function SearchBox({ value, onChange }: { value?: string; onChange: (value?: string) => void }) {
  const [typed, setTyped] = useState(value ?? "");
  const send = useRef(onChange);
  send.current = onChange;
  useEffect(() => {
    if (typed === (value ?? "")) return;
    const timer = setTimeout(() => send.current(typed || undefined), 300);
    return () => clearTimeout(timer);
  }, [typed, value]);
  return (
    <input
      type="search"
      aria-label={m.upgrade_search()}
      placeholder={m.upgrade_search()}
      value={typed}
      onChange={(e) => setTyped(e.target.value)}
      className={cx(inputClass, "w-full sm:w-52")}
    />
  );
}
