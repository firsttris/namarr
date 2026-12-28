import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { LibrarySpace } from "~/components/LibrarySpace";
import { cx, Panel } from "~/components/ui";
import type { getLibraryOverview } from "~/functions/collection.functions";
import { num } from "~/lib/format";
import { localeOf } from "~/lib/i18n";
import { formatName } from "~/lib/library-savings";
import type { Space } from "~/lib/library-space";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

type Overview = Awaited<ReturnType<typeof getLibraryOverview>>;
type Title = Overview["titles"][number];

const SHOWN = 25;
const LINK = "inline-block max-w-full [overflow-wrap:anywhere] font-medium text-strong pointer-coarse:py-3";

/** What takes the space and where to get some back. Nothing here changes a file. */
export function LibraryStorage({
  titles,
  inspection,
  tracks,
  space,
  onSpace,
}: {
  titles: Title[];
  inspection: Overview["inspection"];
  tracks: Overview["tracks"];
  /** The level of the chart, as the address says. */
  space?: Space;
  onSpace: (space?: Space) => void;
}) {
  const locale = localeOf();
  if (!titles.length) return <Panel className="px-5 py-5 text-sm text-muted">{m.library_overviewEmpty()}</Panel>;
  const size = (bytes: number) => formatBytes(bytes, locale);
  const about = (bytes: number) => m.library_saveAbout({ size: size(bytes) });
  const total = titles.reduce((n, t) => n + t.health.bytes, 0);
  const files = titles.reduce((n, t) => n + t.fileCount, 0);
  const missing = files - titles.reduce((n, t) => n + t.health.inspected, 0);
  const duplicates = titles.reduce((n, t) => n + t.health.duplicateBytes, 0);
  const worth = titles
    .flatMap((title) => title.health.savings.map((s) => ({ ...s, title, saved: s.bytes - s.estimate })))
    .sort((a, b) => b.saved - a.saved);
  const unneeded = titles
    .flatMap((title) => title.health.tracks.map((s) => ({ ...s, title })))
    .sort((a, b) => b.bytes - a.bytes || b.files - a.files);
  const sound = unneeded.reduce((n, s) => n + s.bytes, 0);
  const unsized = unneeded.reduce((n, s) => n + s.unknown, 0);
  // What the sound tracks take is counted there, not again under converting
  const overlap = worth.reduce((n, s) => n + s.overlap, 0);
  const convert = worth.reduce((n, s) => n + s.saved, 0) - overlap;
  // Before a single file was looked into, "0 B" would claim that there is nothing to gain
  const known = files > missing;

  return (
    <div className="flex flex-col gap-5">
      <Panel className="flex flex-col">
        <div className="flex flex-col gap-1 px-4 py-4 sm:px-5">
          <h2 className="m-0 text-base font-semibold">{m.library_saveTitle()}</h2>
          <span className="text-3xl font-semibold text-strong">
            {!known ? m.library_saveUnknown() : convert || sound ? about(duplicates + convert + sound) : size(duplicates)}
          </span>
          <span className="text-[13px] text-muted">
            {m.library_storageTotal({ size: size(total) })} {m.library_storageFiles({ n: files, shown: num(files, locale) })}
          </span>
        </div>
        <div className="grid divide-y divide-row border-t border-row sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          <Way name={m.library_storageDuplicates()} value={size(duplicates)} note={m.library_storageDuplicatesHint()}>
            {duplicates > 0 && (
              <Link to="/library" search={{ tab: "overview", filter: "duplicates" }} className="self-start text-[13px] pointer-coarse:py-3">
                {m.library_saveShowDuplicates()} →
              </Link>
            )}
          </Way>
          <Way
            name={m.library_saveConvert()}
            value={!known ? m.library_saveUnknown() : convert ? about(convert) : size(0)}
            note={overlap ? `${m.library_saveConvertHint()} ${m.storage_tracksFirst()}` : m.library_saveConvertHint()}
          />
          <Way
            name={m.storage_tracks()}
            value={!known || !tracks.keep.length ? m.library_saveUnknown() : sound ? about(sound) : size(0)}
            note={tracks.keep.length ? m.storage_tracksHint() : m.storage_tracksNoKeep()}
          >
            {!tracks.keep.length && (
              <Link to="/settings" search={{ tab: "tracks" }} className="self-start text-[13px] pointer-coarse:py-3">
                {m.remove_setLanguages()} →
              </Link>
            )}
            {unsized > 0 && <span className="text-xs text-muted">{m.storage_tracksUnknown({ n: unsized })}</span>}
            {!tracks.available && <span className="text-[13px] text-accent">{m.storage_tracksNoTool()}</span>}
            {unneeded.length > 0 && (
              <a href="#unneeded-tracks" className="self-start text-[13px] pointer-coarse:py-3">
                {m.storage_tracksShow()} →
              </a>
            )}
          </Way>
        </div>
        {(missing > 0 || !inspection.available) && (
          <div role="status" className="flex flex-col gap-1 border-t border-row px-4 py-3 text-[13px] text-accent sm:px-5">
            {missing > 0 && <span>{m.library_saveMissing({ n: missing, shown: num(missing, locale) })}</span>}
            {!inspection.available ? (
              <span>{m.library_inspectNoProbe()}</span>
            ) : (
              inspection.running &&
              inspection.total > 0 && (
                <span>{m.library_inspecting({ done: num(inspection.done, locale), total: num(inspection.total, locale) })}</span>
              )
            )}
          </div>
        )}
      </Panel>

      <Section title={m.library_saveWorth()}>
        <Worth rows={worth} inspected={known} space={space} />
      </Section>

      {tracks.keep.length > 0 && known && (
        <Section id="unneeded-tracks" title={m.storage_tracks()}>
          {!unneeded.length && <li className="px-4 py-4 text-[13px] text-muted sm:px-5">{m.storage_tracksNothing()}</li>}
          {unneeded.slice(0, SHOWN).map((r) => (
            <Row
              key={`${r.title.id} ${r.season}`}
              share={unneeded[0]!.bytes ? r.bytes / unneeded[0]!.bytes : 0}
              value={r.bytes ? m.library_saveLess({ size: size(r.bytes) }) : m.library_saveUnknown()}
              detail={<span className="text-xs text-muted">{m.library_fileCount({ n: r.files })}</span>}
            >
              <Link
                to="/library/$titleId"
                params={{ titleId: String(r.title.id) }}
                search={{ from: "storage", space, ...(r.season === null ? {} : { season: r.season }) }}
                className={LINK}
              >
                {r.title.title}
                {r.season !== null && ` · ${m.library_season({ n: r.season })}`}
              </Link>
            </Row>
          ))}
          <More of={unneeded.length} />
        </Section>
      )}

      <LibrarySpace titles={titles} space={space} onSpace={onSpace} />

      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Shares title={m.library_storageByResolution()} total={total} rows={titles.flatMap((t) => t.health.resolutions)} by="resolution" />
        <Shares title={m.library_storageByFormat()} total={total} rows={titles.flatMap((t) => t.health.formats)} by="codec" />
      </div>
    </div>
  );
}

type WorthRow = Title["health"]["savings"][number] & { title: Title; saved: number };

function Worth({ rows, inspected, space }: { rows: WorthRow[]; inspected: boolean; space?: Space }) {
  const locale = localeOf();
  const size = (bytes: number) => formatBytes(bytes, locale);
  const rate = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  if (!rows.length)
    return (
      <li className="px-4 py-4 text-[13px] text-muted sm:px-5">{inspected ? m.library_saveNothing() : m.library_saveNotInspected()}</li>
    );
  const top = rows[0]!.saved;
  return (
    <>
      {rows.slice(0, SHOWN).map((r) => (
        <Row
          key={`${r.title.id} ${r.season}`}
          share={r.saved / top}
          value={m.library_saveLess({ size: size(r.saved) })}
          detail={
            <span className="flex flex-wrap gap-x-3 text-xs text-muted *:whitespace-nowrap">
              <span>{r.resolutions.join(", ")}</span>
              <span>
                {r.codecs.map(formatName).join(", ")}
                {r.codecs.some((c) => c !== "H.265") && (
                  <>
                    <Arrow />
                    H.265
                  </>
                )}
              </span>
              <span>{rate.format((r.bytes * 8) / r.seconds / 1e6)} Mbit/s</span>
              <span>
                {size(r.bytes)}
                <Arrow />
                {m.library_saveAbout({ size: size(r.estimate) })}
              </span>
              {r.season !== null && <span>{m.library_fileCount({ n: r.files })}</span>}
            </span>
          }
        >
          <Link
            to="/library/$titleId"
            params={{ titleId: String(r.title.id) }}
            search={{ from: "storage", space, ...(r.season === null ? {} : { season: r.season }) }}
            className={LINK}
          >
            {r.title.title}
            {r.season !== null && ` · ${m.library_season({ n: r.season })}`}
          </Link>
        </Row>
      ))}
      <More of={rows.length} />
    </>
  );
}

const More = ({ of }: { of: number }) =>
  of > SHOWN && <li className="px-4 py-2.5 text-xs text-muted sm:px-5">{m.library_firstOnly({ n: SHOWN })}</li>;

const Arrow = () => (
  <>
    <span aria-hidden="true"> → </span>
    <span className="sr-only"> {m.history_to()} </span>
  </>
);

/** Files and bytes by resolution or format; a format leads to the titles that have it. */
function Shares<K extends "resolution" | "codec">({
  title,
  total,
  rows,
  by,
}: {
  title: string;
  total: number;
  rows: (Record<K, string> & { files: number; bytes: number })[];
  by: K;
}) {
  const locale = localeOf();
  const sums = new Map<string, { files: number; bytes: number }>();
  for (const r of rows) {
    const sum = sums.get(r[by]) ?? { files: 0, bytes: 0 };
    sums.set(r[by], { files: sum.files + r.files, bytes: sum.bytes + r.bytes });
  }
  return (
    <Section title={title}>
      {[...sums]
        .sort(([, a], [, b]) => b.bytes - a.bytes)
        .map(([key, r]) => (
          <Row key={key} share={total ? r.bytes / total : 0} value={formatBytes(r.bytes, locale)}>
            {by === "codec" && key ? (
              <Link to="/library" search={{ tab: "overview", format: key }} className={cx(LINK, "font-mono")}>
                {formatName(key)}
              </Link>
            ) : (
              <span className={cx("font-medium", key && "font-mono")}>{key || m.library_storageUnknown()}</span>
            )}{" "}
            <span className="text-xs text-muted">{m.library_storageFiles({ n: r.files, shown: num(r.files, locale) })}</span>
          </Row>
        ))}
    </Section>
  );
}

function Way({ name, value, note, children }: { name: string; value: string; note: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 px-4 py-3.5 sm:px-5">
      <h3 className="m-0 text-[13px] font-medium text-muted">{name}</h3>
      <span className="text-xl font-semibold text-strong">{value}</span>
      <span className="text-[13px] text-muted">{note}</span>
      {children}
    </div>
  );
}

function Section({ title, actions, id, children }: { title: string; actions?: ReactNode; id?: string; children: ReactNode }) {
  return (
    <Panel id={id} className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-row px-4 py-3 sm:px-5">
        <h2 className="m-0 text-base font-semibold">{title}</h2>
        {actions}
      </div>
      <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">{children}</ul>
    </Panel>
  );
}

function Row({ share, value, detail, children }: { share: number; value: string; detail?: ReactNode; children: ReactNode }) {
  return (
    <li className="flex flex-col gap-1.5 px-4 py-2.5 text-sm sm:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="min-w-0 break-words">{children}</span>
        <span className="ml-auto flex-shrink-0 font-mono text-xs">{value}</span>
      </div>
      {detail}
      <div aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-panel-2">
        <div className="h-full rounded-full bg-accent-fill" style={{ width: `${share * 100}%` }} />
      </div>
    </li>
  );
}
