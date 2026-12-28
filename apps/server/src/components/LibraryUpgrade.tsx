import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { ChevronIcon } from "~/components/icons";
import { QuasarrResults } from "~/components/QuasarrResults";
import { UpgradeArrivals } from "~/components/UpgradeArrivals";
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
import { formatName } from "~/lib/library-savings";
import { formatBytes } from "~/lib/transfer";
import { REASONS, type Reason, THRESHOLDS, UPGRADE_PAGE, type UpgradeSearch } from "~/lib/upgrade";
import * as m from "~/paraglide/messages";

type List = Awaited<ReturnType<typeof getUpgradeList>>;
type Entry = List["entries"][number];
type Have = Extract<Entry, { kind: "movie" }>["have"];
type Season = Extract<Entry, { kind: "series" }>["seasons"][number];
type Episode = Awaited<ReturnType<typeof getUpgradeEpisodes>>[number];
type Release = Awaited<ReturnType<typeof searchUpgradeFn>>["items"][number];

/** What one search is for. */
type Target = { key: string; label: string; titleId: number; category: "tv" | "movies"; season?: number; episode?: number };

const two = (n: number) => String(n).padStart(2, "0");

export const haveText = (have: Have, locale: string) =>
  [
    have.resolutions.join(" / "),
    have.languages.map((l) => (l === "und" ? m.library_noLanguage() : languageName(l, locale))).join(", "),
    formatBytes(have.size, locale),
  ]
    .filter(Boolean)
    .join(" · ");

const PROPERTIES = {
  resolution: m.upgrade_propResolution,
  language: m.upgrade_propLanguage,
  source: m.upgrade_propSource,
  codec: m.upgrade_propCodec,
  size: m.upgrade_propSize,
};
const RESULTS = {
  better: m.upgrade_better,
  worse: m.upgrade_worse,
  same: m.upgrade_same,
  unknown: m.upgrade_unknown,
  larger: m.upgrade_larger,
  smaller: m.upgrade_smaller,
};

/** A release next to what is there, property by property. */
function Comparison({ release, present }: { release: Release; present: Awaited<ReturnType<typeof searchUpgradeFn>>["present"] }) {
  const locale = localeOf();
  const cam = release.cam && <p className="m-0 text-xs font-medium text-danger">{m.upgrade_cam()}</p>;
  if (!release.compare) return cam || null;
  const languages = (list: string[]) => list.map((l) => (l === "und" ? m.library_noLanguage() : languageName(l, locale))).join(", ");
  const values: Record<keyof typeof PROPERTIES, [string | undefined, string | undefined]> = {
    resolution: [release.resolution, present.resolution],
    language: [languages(release.languages), present.languages && languages(present.languages)],
    source: [release.source, present.source],
    codec: [release.videoCodec && formatName(release.videoCodec), present.videoCodec && formatName(present.videoCodec)],
    size: [release.sizeBytes === null ? undefined : formatBytes(release.sizeBytes, locale), formatBytes(present.size, locale)],
  };
  return (
    <>
      {cam}
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 py-1 text-xs">
        {release.compare.map(({ key, result }) => (
          <div key={key} className="contents">
            <dt className="text-muted">{PROPERTIES[key]()}</dt>
            <dd className="m-0 flex flex-wrap gap-x-2">
              <span className="text-ink">{values[key][0] || "–"}</span>
              <span className="text-dim">{m.upgrade_present({ what: values[key][1] || "–" })}</span>
              <span className={cx("font-medium", result === "better" ? "text-ok" : result === "worse" ? "text-danger" : "text-muted")}>
                {RESULTS[result]()}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}

export function LibraryUpgrade({ search, onChange }: { search: UpgradeSearch; onChange: (next: Partial<UpgradeSearch>) => void }) {
  const qc = useQueryClient();
  const locale = localeOf();
  const [limit, setLimit] = useState(UPGRADE_PAGE);
  const { below = "1080p", wanted: chosen, reason, q, order = "title", kept } = search;
  const params = { below, wanted: chosen, reason, q, order, limit };
  const list = useQuery({
    queryKey: ["library", "upgrade", params],
    queryFn: () => getUpgradeList({ data: params }),
    // What is on the screen stays while the next answer is on its way
    placeholderData: (before) => before,
    refetchInterval: (query) => (query.state.data?.inspecting ? 5000 : false),
  });
  const [target, setTarget] = useState<Target>();
  const releases = useMutation({
    mutationFn: (t: Target) =>
      searchUpgradeFn({ data: { titleId: t.titleId, season: t.season, episode: t.episode, wanted: list.data!.wanted } }),
  });
  // The button that was used goes away with its entry: the focus stays at the top of the list
  const status = useRef<HTMLParagraphElement>(null);
  const keep = useMutation({
    mutationFn: (v: { titleId: number; season: number | null; kept: boolean; name: string }) => keepAsIsFn({ data: v }),
    onMutate: () => status.current?.focus(),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["library", "upgrade"] }),
  });

  const data = list.data;
  if (!data)
    return (
      <Panel className="px-5 py-4 text-[13px] text-muted">{list.error ? <ErrorNote error={list.error} /> : m.upgrade_reading()}</Panel>
    );

  const wanted = data.wanted;
  const language = languageName(wanted, locale);
  const reasonName = (r: Reason) =>
    r === "resolution"
      ? m.upgrade_reasonResolution({ resolution: below })
      : r === "language"
        ? m.upgrade_reasonLanguage({ language })
        : m.upgrade_reasonDamaged();
  /** `above`: the reasons of the line this one unfolds from; the same are not said again. */
  const reasonBadges = (of: Reason[], above?: Reason[]) =>
    above?.join() !== of.join() && (
      <span className="flex flex-wrap gap-1.5">
        {of.map((r) => (
          <span
            key={r}
            className={cx("rounded bg-panel-2 px-1.5 py-0.5 text-[11px] font-medium", r === "damaged" ? "text-danger" : "text-accent")}
          >
            {reasonName(r)}
          </span>
        ))}
      </span>
    );

  const find = (t: Target) => {
    setTarget(t);
    releases.mutate(t);
  };
  const canSearch = (e: Entry) => data.quasarrConfigured && e.searchable;
  const noImdb = (e: Entry) => data.quasarrConfigured && !e.searchable && <span className="text-xs text-dim">{m.upgrade_noImdb()}</span>;
  const findButton = (t: Target, label = m.upgrade_findRelease()) => (
    <Button size="sm" aria-label={m.upgrade_findName({ name: t.label })} disabled={releases.isPending} onClick={() => find(t)}>
      {label}
    </Button>
  );
  const keepButton = (e: Entry, season: number | null, name: string) => (
    <Button
      size="sm"
      variant="ghost"
      aria-label={m.upgrade_keepName({ name })}
      disabled={keep.isPending}
      onClick={() => keep.mutate({ titleId: e.titleId, season, kept: true, name })}
    >
      {m.upgrade_keep()}
    </Button>
  );
  const results = (key: string) =>
    target?.key === key && (
      <QuasarrResults<Release>
        key={key}
        plain
        label={target.label}
        search={releases}
        category={target.category}
        about={{ titleId: target.titleId, season: target.season, episode: target.episode, wish: true }}
        note={releases.data && <p className="m-0 text-xs text-muted">{m.upgrade_promise()}</p>}
        details={(rel) => <Comparison release={rel} present={releases.data!.present} />}
        onClose={() => setTarget(undefined)}
      />
    );

  const title = (e: Entry) => (
    <Link
      to="/library/$titleId"
      params={{ titleId: String(e.titleId) }}
      className="inline-block max-w-full font-medium text-strong [overflow-wrap:anywhere] pointer-coarse:py-2"
    >
      {e.title}
      {e.year ? ` (${e.year})` : ""}
    </Link>
  );

  const languages = [...new Set([wanted, ...data.languages])].sort((a, b) =>
    languageName(a, locale).localeCompare(languageName(b, locale), locale),
  );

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
      <UpgradeArrivals wanted={chosen} />

      <div className="flex flex-wrap items-center gap-2.5">
        <SearchBox value={q} onChange={(q) => onChange({ q })} />
        <Select aria-label={m.upgrade_below()} value={below} onChange={(e) => onChange({ below: e.target.value as typeof below })}>
          {THRESHOLDS.map((t) => (
            <option key={t} value={t}>
              {m.upgrade_belowOption({ resolution: t })}
            </option>
          ))}
        </Select>
        <Select aria-label={m.upgrade_language()} value={wanted} onChange={(e) => onChange({ wanted: e.target.value })}>
          {languages.map((l) => (
            <option key={l} value={l}>
              {languageName(l, locale)}
            </option>
          ))}
        </Select>
        <Select
          aria-label={m.upgrade_reason()}
          value={reason ?? ""}
          onChange={(e) => onChange({ reason: (e.target.value || undefined) as Reason | undefined })}
        >
          <option value="">{m.upgrade_reasonAny()}</option>
          {REASONS.map((r) => (
            <option key={r} value={r}>
              {m.upgrade_reasonCount({ reason: reasonName(r), n: num(data.counts[r], locale) })}
            </option>
          ))}
        </Select>
        <div role="group" aria-label={m.upgrade_sort()} className={segmentGroupClass()}>
          {(["title", "most"] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={order === s}
              onClick={() => onChange({ order: s })}
              className={segmentClass(order === s)}
            >
              {s === "title" ? m.upgrade_sortTitle() : m.upgrade_sortMost()}
            </button>
          ))}
        </div>
        {(data.kept.length > 0 || kept) && (
          <Button
            size="sm"
            variant={kept ? "marked" : "ghost"}
            aria-pressed={Boolean(kept)}
            onClick={() => onChange({ kept: kept ? undefined : true })}
          >
            {m.upgrade_showKept({ n: num(data.kept.length, locale) })}
          </Button>
        )}
      </div>

      {!data.probeAvailable ? (
        <p className="m-0 text-[13px] text-accent">{m.upgrade_noProbe()}</p>
      ) : (
        data.unread > 0 && <p className="m-0 text-[13px] text-muted">{m.upgrade_unread({ n: num(data.unread, locale) })}</p>
      )}
      <ErrorNote error={list.error ?? keep.error} />

      <p ref={status} role="status" tabIndex={-1} className="m-0 text-[13px] text-muted">
        {m.upgrade_total({ n: num(kept ? data.kept.length : data.total, locale) })}
      </p>

      {kept ? (
        <Panel>
          <p className="m-0 border-b border-row px-4 py-2.5 text-[13px] text-muted sm:px-5">{m.upgrade_keptNotSorted()}</p>
          {data.kept.length === 0 ? (
            <p className="m-0 px-5 py-4 text-[13px] text-muted">{m.upgrade_keptEmpty()}</p>
          ) : (
            <ul className="m-0 flex list-none flex-col p-0">
              {data.kept.map((k) => {
                const name = k.season === null ? k.title : `${k.title} · ${m.upgrade_season({ season: k.season })}`;
                return (
                  <li
                    key={`${k.titleId}-${k.season}`}
                    className="flex flex-wrap items-center gap-3 border-b border-row px-4 py-2.5 text-sm sm:px-5"
                  >
                    <Link to="/library/$titleId" params={{ titleId: String(k.titleId) }} className="min-w-0 flex-grow text-strong">
                      {name}
                    </Link>
                    <Button
                      size="sm"
                      aria-label={m.upgrade_takeBackName({ name })}
                      disabled={keep.isPending}
                      onClick={() => keep.mutate({ titleId: k.titleId, season: k.season, kept: false, name })}
                    >
                      {m.upgrade_takeBack()}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      ) : data.entries.length === 0 ? (
        <Panel className="px-5 py-4 text-[13px] text-muted">{m.upgrade_empty()}</Panel>
      ) : (
        <>
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
            {data.entries.map((e) => (
              <li key={e.titleId}>
                <Panel>
                  {e.kind === "movie" ? (
                    <>
                      <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
                        <Poster title={e.title} src={e.poster ?? undefined} size="sm" />
                        <div className="flex min-w-0 flex-grow basis-48 flex-col items-start gap-1">
                          {title(e)}
                          {reasonBadges(e.reasons)}
                          <span className="text-xs text-muted">{haveText(e.have, locale)}</span>
                          {noImdb(e)}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {canSearch(e) && findButton({ key: `${e.titleId}`, label: e.title, titleId: e.titleId, category: "movies" })}
                          {keepButton(e, null, e.title)}
                        </div>
                      </div>
                      {results(`${e.titleId}`)}
                    </>
                  ) : (
                    <Series
                      entry={e}
                      head={title(e)}
                      reasons={reasonBadges(e.reasons)}
                      note={noImdb(e)}
                      openFirst={data.entries.length === 1}
                      season={(s) => {
                        const name = `${e.title} · ${m.upgrade_season({ season: s.season })}`;
                        return (
                          <SeasonRow
                            key={s.season}
                            season={s}
                            of={{ titleId: e.titleId, season: s.season, below, wanted, reason }}
                            reasons={reasonBadges(s.reasons, e.reasons)}
                            actions={
                              <>
                                {canSearch(e) &&
                                  findButton(
                                    { key: `${e.titleId}-${s.season}`, label: name, titleId: e.titleId, category: "tv", season: s.season },
                                    m.upgrade_findSeason(),
                                  )}
                                {keepButton(e, s.season, name)}
                              </>
                            }
                            results={results(`${e.titleId}-${s.season}`)}
                            episode={(ep) => {
                              const code = `S${two(s.season)}E${two(ep.episode)}`;
                              const key = `${e.titleId}-${s.season}-${ep.episode}`;
                              return (
                                <li key={ep.episode} className="border-t border-row">
                                  <div className="flex flex-wrap items-center gap-3 px-4 py-2 sm:px-5">
                                    <div className="flex min-w-0 flex-grow basis-48 flex-col items-start gap-1 text-sm">
                                      <span className="font-mono text-strong">{code}</span>
                                      {reasonBadges(ep.reasons, s.reasons)}
                                      <span className="text-xs text-muted">{haveText(ep.have, locale)}</span>
                                    </div>
                                    {canSearch(e) &&
                                      findButton({
                                        key,
                                        label: `${e.title} ${code}`,
                                        titleId: e.titleId,
                                        category: "tv",
                                        season: s.season,
                                        episode: ep.episode,
                                      })}
                                  </div>
                                  {results(key)}
                                </li>
                              );
                            }}
                          />
                        );
                      }}
                    />
                  )}
                </Panel>
              </li>
            ))}
          </ul>
          {data.total > data.entries.length && (
            <Button className="self-center" onClick={() => setLimit(limit + UPGRADE_PAGE)}>
              {m.upgrade_more({ n: Math.min(UPGRADE_PAGE, data.total - data.entries.length) })}
            </Button>
          )}
        </>
      )}
    </div>
  );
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
      className={cx(inputClass, "min-w-40 flex-grow sm:max-w-56")}
    />
  );
}

const episodesText = (n: number) => (n === 1 ? m.upgrade_oneEpisode() : m.upgrade_episodes({ n }));

/** A series as one line that unfolds into its seasons. */
function Series(props: {
  entry: Extract<Entry, { kind: "series" }>;
  head: ReactNode;
  reasons: ReactNode;
  note: ReactNode;
  openFirst: boolean;
  season: (s: Season) => ReactNode;
}) {
  const [open, setOpen] = useState(props.openFirst);
  const id = useId();
  const { entry } = props;
  const episodes = entry.seasons.reduce((n, s) => n + s.episodes, 0);
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
        <Poster title={entry.title} src={entry.poster ?? undefined} size="sm" />
        <div className="flex min-w-0 flex-grow basis-48 flex-col items-start gap-1">
          {props.head}
          {props.reasons}
          {props.note}
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className={buttonClass({ size: "sm" })}
        >
          <ChevronIcon direction={open ? "up" : "down"} />
          {episodesText(episodes)}
          <span className="sr-only">: {entry.title}</span>
        </button>
      </div>
      {open && <div id={id}>{entry.seasons.map(props.season)}</div>}
    </>
  );
}

function SeasonRow(props: {
  season: Season;
  of: Parameters<typeof getUpgradeEpisodes>[0]["data"];
  reasons: ReactNode;
  actions: ReactNode;
  results: ReactNode;
  episode: (ep: Episode) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { season } = props;
  const list = useQuery({
    queryKey: ["library", "upgrade", "episodes", props.of],
    queryFn: () => getUpgradeEpisodes({ data: props.of }),
    enabled: open,
  });
  return (
    <div className="border-t border-line bg-panel-2/40">
      <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 sm:px-5">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-grow basis-48 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left text-sm text-ink pointer-coarse:min-h-11"
        >
          <ChevronIcon direction={open ? "up" : "down"} />
          <span className="flex flex-col items-start gap-1">
            <span className="font-medium">
              {m.upgrade_season({ season: season.season })} · {episodesText(season.episodes)}
            </span>
            {props.reasons}
          </span>
        </button>
        <div className="flex flex-wrap gap-2">{props.actions}</div>
      </div>
      {props.results}
      {open && (
        <div id={id}>
          <ErrorNote error={list.error} />
          <ul className="m-0 flex list-none flex-col p-0">{list.data?.map(props.episode)}</ul>
        </div>
      )}
    </div>
  );
}
