import { FORMATS, type Format } from "@namarr/core/convert/options";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { Chevron, FORMAT_NAMES, LibrarySpace, NAME, ROW, ROW_LINK } from "~/components/LibrarySpace";
import { cx, Panel, segmentClass, segmentGroupClass } from "~/components/ui";
import type { getLibraryOverview } from "~/functions/collection.functions";
import { num } from "~/lib/format";
import { localeOf } from "~/lib/i18n";
import { formatName } from "~/lib/library-savings";
import { type Space, spacePath, spaceTree } from "~/lib/library-space";
import { type Part, partsOf, selection, type Tally, tally, worth } from "~/lib/library-storage";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

type Overview = Awaited<ReturnType<typeof getLibraryOverview>>;

const SHOWN = 25;
const NAMED = 5;
const FORMAT_KEY = "namarr.storage.format";
/** A link that stands alone in a card: no underline, the chevron says it leads somewhere. */
const ACTION =
  "inline-flex min-h-8 items-center gap-1 self-start rounded-md text-[13px] font-medium no-underline hover:bg-hover pointer-coarse:min-h-11";

/** What takes the space and where to get some back. Nothing here changes a file. */
export function LibraryStorage({
  titles,
  inspection,
  tracks,
  space,
  onSpace,
}: {
  titles: Overview["titles"];
  inspection: Overview["inspection"];
  tracks: Overview["tracks"];
  /** The level of the chart, as the address says. */
  space?: Space;
  onSpace: (space?: Space) => void;
}) {
  const locale = localeOf();
  const [format, choose] = useFormat();
  // Once per state of the library: thousands of titles, and every hover over the rings renders again
  const { root, parts } = useMemo(
    () => ({
      root: spaceTree(titles, {
        root: m.library_title(),
        movie: m.library_kindMovies(),
        series: m.library_kindSeries(),
        season: (n) => (n === null ? m.library_spaceNoSeason() : m.library_season({ n })),
      }),
      parts: partsOf(titles),
      // The names are in the language of the page
      locale,
    }),
    [titles, locale],
  );
  const path = spacePath(root, space);
  const level = path[path.length - 1]!;
  const chosen = useMemo(() => {
    const found = selection(level, parts);
    return { parts: found, sum: tally(found, format) };
  }, [level, parts, format]);
  if (!titles.length) return <Panel className="px-5 py-5 text-sm text-muted">{m.library_overviewEmpty()}</Panel>;
  const { sum } = chosen;
  const scope =
    path.length > 1
      ? path
          .slice(1)
          .map((n) => n.name)
          .join(" · ")
      : m.storage_whole();

  return (
    <div className="flex flex-col gap-5">
      <LibrarySpace path={path} parts={parts} format={format} onFormat={choose} space={space} onSpace={onSpace} />

      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 aria-live="polite" className="m-0 text-xl font-semibold [overflow-wrap:anywhere] text-strong">
          {scope}
        </h2>
        <span className="text-[13px] text-muted">{m.library_fileCount({ n: sum.files })}</span>
      </div>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(17rem,100%),1fr))] items-start gap-5">
        <Ways key={level.key} parts={chosen.parts} sum={sum} format={format} tracks={tracks} space={space} />
        <Shares title={m.library_storageByFormat()} total={sum.bytes} rows={sum.formats} linked />
        <Shares title={m.library_storageByResolution()} total={sum.bytes} rows={sum.resolutions} />
      </div>

      <Worth
        key={level.key}
        parts={chosen.parts}
        sum={sum}
        format={format}
        inspection={inspection}
        choose={level.kind === "root"}
        space={space}
      />
    </div>
  );
}

/** The format converted to, kept over the way to a title page and back. */
function useFormat(): [Format, (format: Format) => void] {
  const [format, setFormat] = useState<Format>("h265");
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(FORMAT_KEY);
      if (FORMATS.includes(saved as Format)) setFormat(saved as Format);
    } catch {
      // ignore storage errors
    }
  }, []);
  return [
    format,
    (next) => {
      setFormat(next);
      try {
        window.localStorage.setItem(FORMAT_KEY, next);
      } catch {
        // ignore storage errors
      }
    },
  ];
}

/** Before a single file was looked into, "0 B" would claim that there is nothing to gain. */
const isKnown = (sum: Tally) => sum.files > (sum.left.find((l) => l.reason === "unread")?.files ?? 0);

const nameOf = ({ title, season }: Part) =>
  title.kind === "series"
    ? `${title.title} · ${season === null ? m.library_spaceNoSeason() : m.library_season({ n: season })}`
    : title.title;

const TitleLink = ({ part, space, described }: { part: Part; space?: Space; described: string }) => (
  <Link
    to="/library/$titleId"
    params={{ titleId: String(part.title.id) }}
    search={{ from: "storage", space, ...(part.season === null ? {} : { season: part.season }) }}
    className={NAME}
    aria-describedby={described}
  >
    {nameOf(part)}
  </Link>
);

/** The three ways to get space back, for the selection. */
function Ways({
  parts,
  sum,
  format,
  tracks,
  space,
}: {
  parts: Part[];
  sum: Tally;
  format: Format;
  tracks: Overview["tracks"];
  space?: Space;
}) {
  const locale = localeOf();
  const id = useId();
  const size = (bytes: number) => formatBytes(bytes, locale);
  const about = (bytes: number) => (bytes ? m.library_saveAbout({ size: size(bytes) }) : size(0));
  const known = isKnown(sum);
  // What the sound tracks take is counted there, not again under converting
  const convert = sum.saved - sum.overlap;
  const unneeded = parts.filter((p) => p.sound).sort((a, b) => b.sound!.bytes - a.sound!.bytes || b.sound!.files - a.sound!.files);
  const total = sum.duplicates + convert + sum.sound;
  const value = (bytes: number) => (known ? about(bytes) : m.library_saveUnknown());

  return (
    <Card title={m.storage_ways()}>
      <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
        <Way name={m.storage_convert({ format: FORMAT_NAMES[format] })} value={value(convert)} note={m.storage_convertHint()}>
          {sum.overlap > 0 && <span className="text-xs text-muted">{m.storage_tracksFirst()}</span>}
        </Way>
        <Way
          name={m.storage_tracks()}
          value={tracks.keep.length ? value(sum.sound) : m.library_saveUnknown()}
          note={tracks.keep.length ? m.storage_tracksHint() : m.storage_tracksNoKeep()}
        >
          {!tracks.keep.length && (
            <Link to="/settings" search={{ tab: "tracks" }} className={ACTION}>
              {m.remove_setLanguages()}
              <Chevron />
            </Link>
          )}
          {sum.soundUnknown > 0 && <span className="text-xs text-muted">{m.storage_tracksUnknown({ n: sum.soundUnknown })}</span>}
          {!tracks.available && <span className="text-xs text-accent">{m.storage_tracksNoTool()}</span>}
          {tracks.keep.length > 0 && known && !unneeded.length && <span className="text-xs text-muted">{m.storage_tracksNothing()}</span>}
          {unneeded.length > 0 && (
            <details className="text-[13px]">
              <summary className="min-h-8 cursor-pointer content-center rounded-md font-medium text-accent hover:bg-hover pointer-coarse:min-h-11">
                {m.storage_tracksShow()}
              </summary>
              <ul className="-mx-4 m-0 mt-1 flex list-none flex-col divide-y divide-row border-t border-row p-0 sm:-mx-5">
                {unneeded.slice(0, SHOWN).map((part) => {
                  const described = `${id}${part.title.id}-${part.season}`;
                  return (
                    <li key={described} className={cx(ROW, ROW_LINK)}>
                      <span className="min-w-0 flex-1">
                        <TitleLink part={part} space={space} described={described} />
                        <span id={described} className="block text-xs text-muted">
                          {m.library_fileCount({ n: part.sound!.files })} ·{" "}
                          {part.sound!.bytes ? about(part.sound!.bytes) : m.library_saveUnknown()}
                        </span>
                      </span>
                      <Chevron />
                    </li>
                  );
                })}
              </ul>
              {unneeded.length > SHOWN && <p className="m-0 pt-2 text-xs text-muted">{m.library_firstOnly({ n: SHOWN })}</p>}
            </details>
          )}
        </Way>
        <Way name={m.library_storageDuplicates()} value={size(sum.duplicates)} note={m.library_storageDuplicatesHint()}>
          {sum.duplicates > 0 && (
            <Link to="/library" search={{ tab: "overview", filter: "duplicates" }} className={ACTION}>
              {m.library_saveShowDuplicates()}
              <Chevron />
            </Link>
          )}
        </Way>
      </ul>
      <div className="flex items-baseline justify-between gap-3 border-t border-line px-4 py-3 sm:px-5">
        <span className="text-[13px] text-muted">{m.storage_waysTotal()}</span>
        <span className="text-xl font-semibold text-strong">{known || total ? about(total) : m.library_saveUnknown()}</span>
      </div>
    </Card>
  );
}

function Way({ name, value, note, children }: { name: string; value: string; note: string; children?: ReactNode }) {
  return (
    <li className="flex flex-col gap-1 px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h4 className="m-0 text-sm font-medium text-strong">{name}</h4>
        <span className="ml-auto text-base font-semibold text-strong">{value}</span>
      </div>
      <span className="text-xs text-muted">{note}</span>
      {children}
    </li>
  );
}

/** Files and bytes by format or resolution; a format leads to the titles that have it. */
function Shares({ title, total, rows, linked }: { title: string; total: number; rows: Tally["formats"]; linked?: boolean }) {
  const locale = localeOf();
  return (
    <Card title={title}>
      <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
        {rows.map((r) => {
          const link = linked && r.key;
          return (
            <li key={r.key} className={cx(ROW, link && ROW_LINK)}>
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="min-w-0">
                    {link ? (
                      <Link to="/library" search={{ tab: "overview", format: r.key }} className={cx(NAME, "font-mono")}>
                        {formatName(r.key)}
                      </Link>
                    ) : (
                      <span className={cx("font-medium text-strong", r.key && "font-mono")}>{r.key || m.library_storageUnknown()}</span>
                    )}{" "}
                    <span className="text-xs text-muted">{m.library_fileCount({ n: r.files })}</span>
                  </span>
                  <span className="ml-auto font-mono text-xs">{formatBytes(r.bytes, locale)}</span>
                </span>
                <span aria-hidden="true" className="block h-1 overflow-hidden rounded-full bg-panel-2">
                  <span className="block h-full rounded-full bg-accent-fill" style={{ width: `${(r.bytes / total) * 100 || 0}%` }} />
                </span>
              </span>
              {link ? <Chevron /> : linked && <span className="w-3.5 flex-shrink-0" />}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

const Card = ({ title, children }: { title: string; children: ReactNode }) => (
  <Panel className="flex min-w-0 flex-col">
    <h3 className="m-0 border-b border-row px-4 py-3 text-base font-semibold sm:px-5">{title}</h3>
    {children}
  </Panel>
);

/** What is worth converting most in the selection, and what was left out of that list. */
function Worth({
  parts,
  sum,
  format,
  inspection,
  choose,
  space,
}: {
  parts: Part[];
  sum: Tally;
  format: Format;
  inspection: Overview["inspection"];
  /** Films and seasons both: each has its own list, so that whole seasons do not push the films out. */
  choose: boolean;
  space?: Space;
}) {
  const locale = localeOf();
  const id = useId();
  const size = (bytes: number) => formatBytes(bytes, locale);
  const rate = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const has = { movie: parts.some((p) => p.title.kind === "movie"), series: parts.some((p) => p.title.kind === "series") };
  const [wanted, setKind] = useState<"movie" | "series">("movie");
  const kind = has[wanted] ? wanted : wanted === "movie" ? "series" : "movie";
  const rows = worth(parts, kind, format);

  return (
    <Panel className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-row px-4 py-2 sm:px-5">
        <h3 className="m-0 py-1 text-base font-semibold">{m.library_saveWorth()}</h3>
        {choose && has.movie && has.series && (
          <fieldset className={cx(segmentGroupClass("sm"), "m-0")}>
            <legend className="sr-only">{m.storage_worthKind()}</legend>
            {(["movie", "series"] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                onClick={() => setKind(k)}
                className={cx(segmentClass(kind === k, "sm"), "px-4 pointer-coarse:h-11")}
              >
                {k === "movie" ? m.library_kindMovies() : m.storage_worthSeasons()}
              </button>
            ))}
          </fieldset>
        )}
      </div>
      <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
        {!rows.length && (
          <li className="px-4 py-4 text-[13px] text-muted sm:px-5">
            {isKnown(sum) ? m.library_saveNothing() : m.library_saveNotInspected()}
          </li>
        )}
        {rows.slice(0, SHOWN).map(({ part, saving, saved }) => {
          const described = `${id}${part.title.id}-${part.season}`;
          return (
            <li key={described} className={cx(ROW, ROW_LINK)}>
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-5">
                <span className="min-w-0 flex-1 basis-56">
                  <TitleLink part={part} space={space} described={described} />
                  <span className="flex flex-wrap gap-x-3 text-xs text-muted *:whitespace-nowrap">
                    <span>{saving.resolutions.join(", ")}</span>
                    <span>{saving.codecs.map(formatName).join(", ")}</span>
                    <span>{rate.format((saving.bytes * 8) / saving.seconds / 1e6)} Mbit/s</span>
                    {part.season !== null && <span>{m.library_fileCount({ n: saving.files })}</span>}
                  </span>
                </span>
                <span id={described} className="flex flex-1 basis-56 flex-wrap items-baseline justify-between gap-x-3">
                  <span className="text-[13px]">
                    {size(saving.bytes)}
                    <span aria-hidden="true"> → </span>
                    <span className="sr-only"> {m.history_to()} </span>
                    {m.library_saveAbout({ size: size(saving.estimate) })}
                  </span>
                  <span className="ml-auto font-semibold whitespace-nowrap text-accent">−{size(saved)}</span>
                </span>
              </span>
              <Chevron />
            </li>
          );
        })}
      </ul>
      <div className="flex flex-col gap-1 border-t border-row px-4 py-3 text-[13px] text-muted sm:px-5">
        {rows.length > SHOWN && <span>{m.library_firstOnly({ n: SHOWN })}</span>}
        <NotListed sum={sum} inspection={inspection} />
      </div>
    </Panel>
  );
}

/** Why something of the selection has no estimate: said, not left out silently. */
function NotListed({ sum, inspection }: { sum: Tally; inspection: Overview["inspection"] }) {
  const locale = localeOf();
  const list = new Intl.ListFormat(locale, { type: "conjunction" });
  const lines = sum.left.map((l) => {
    const n = l.files;
    if (l.reason === "dv" || l.reason === "hdr10plus") {
      const names = l.parts.slice(0, NAMED).map(nameOf);
      if (l.parts.length > NAMED) names.push(m.storage_more({ n: num(l.parts.length - NAMED, locale) }));
      const text = l.reason === "dv" ? m.storage_lostDv : m.storage_lostHdr10plus;
      return text({ names: list.format(names) });
    }
    if (l.reason === "unread") return m.library_saveMissing({ n, shown: num(n, locale) });
    if (l.reason === "damaged") return m.storage_damaged({ n });
    return l.reason === "unknown" ? m.storage_noDetails({ n }) : m.storage_format({ n });
  });
  return (
    <>
      {lines.length ? (
        <>
          <h4 className="m-0 text-[13px] font-semibold">{m.storage_notListed()}</h4>
          {lines.map((line) => (
            <span key={line} className="[overflow-wrap:anywhere]">
              {line}
            </span>
          ))}
        </>
      ) : (
        <span>{m.storage_allListed()}</span>
      )}
      {(!inspection.available || (inspection.running && inspection.total > 0)) && (
        <span role="status" className="text-accent">
          {inspection.available
            ? m.library_inspecting({ done: num(inspection.done, locale), total: num(inspection.total, locale) })
            : m.library_inspectNoProbe()}
        </span>
      )}
    </>
  );
}
