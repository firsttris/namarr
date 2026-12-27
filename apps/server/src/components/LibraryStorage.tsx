import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cx, Panel } from "~/components/ui";
import type { getLibraryOverview } from "~/functions/collection.functions";
import { num } from "~/lib/format";
import { localeOf } from "~/lib/i18n";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

type Title = Awaited<ReturnType<typeof getLibraryOverview>>["titles"][number];

const LARGEST = 25;

/** What takes the space: by resolution, by duplicates, by title. */
export function LibraryStorage({ titles }: { titles: Title[] }) {
  const locale = localeOf();
  if (!titles.length) return <Panel className="px-5 py-5 text-sm text-muted">{m.library_overviewEmpty()}</Panel>;
  const total = titles.reduce((n, t) => n + t.health.bytes, 0);
  const files = titles.reduce((n, t) => n + t.fileCount, 0);
  const duplicates = titles.reduce((n, t) => n + t.health.duplicateBytes, 0);
  const byResolution = new Map<string, { files: number; bytes: number }>();
  for (const r of titles.flatMap((t) => t.health.resolutions)) {
    const entry = byResolution.get(r.resolution) ?? { files: 0, bytes: 0 };
    byResolution.set(r.resolution, { files: entry.files + r.files, bytes: entry.bytes + r.bytes });
  }
  const resolutions = [...byResolution].sort(([, a], [, b]) => b.bytes - a.bytes);
  const largest = [...titles].sort((a, b) => b.health.bytes - a.health.bytes).slice(0, LARGEST);
  const top = largest[0]?.health.bytes ?? 0;

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-5 sm:grid-cols-2">
        <Figure
          name={m.library_storageTotal()}
          value={formatBytes(total, locale)}
          note={m.library_storageFiles({ n: files, shown: num(files, locale) })}
        />
        <Figure name={m.library_storageDuplicates()} value={formatBytes(duplicates, locale)} note={m.library_storageDuplicatesHint()}>
          {duplicates > 0 && (
            <Link to="/library" search={{ tab: "overview", filter: "duplicates" }} className="text-[13px] pointer-coarse:py-3">
              {m.library_filterDuplicates()} →
            </Link>
          )}
        </Figure>
      </div>
      <Section title={m.library_storageByResolution()}>
        {resolutions.map(([resolution, r]) => (
          <Row key={resolution} share={total ? r.bytes / total : 0} value={formatBytes(r.bytes, locale)}>
            <span className={cx("font-medium", resolution && "font-mono")}>{resolution || m.library_storageUnknown()}</span>{" "}
            <span className="text-xs text-muted">{m.library_storageFiles({ n: r.files, shown: num(r.files, locale) })}</span>
          </Row>
        ))}
      </Section>
      <Section title={m.library_storageLargest()}>
        {largest.map((t) => (
          <Row key={t.id} share={top ? t.health.bytes / top : 0} value={formatBytes(t.health.bytes, locale)}>
            <Link
              to="/library/$titleId"
              params={{ titleId: String(t.id) }}
              className="inline-block font-medium text-strong pointer-coarse:py-3"
            >
              {t.title}
            </Link>{" "}
            {t.fileCount > 1 && (
              <span className="text-xs text-muted">
                {m.library_storagePerFile({ size: formatBytes(Math.round(t.health.bytes / t.fileCount), locale) })}
              </span>
            )}
          </Row>
        ))}
      </Section>
    </div>
  );
}

function Figure({ name, value, note, children }: { name: string; value: string; note: string; children?: ReactNode }) {
  return (
    <Panel className="flex flex-col gap-1 px-5 py-4">
      <span className="text-[13px] text-muted">{name}</span>
      <span className="text-2xl font-semibold text-strong">{value}</span>
      <span className="text-[13px] text-muted">{note}</span>
      {children}
    </Panel>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Panel className="flex flex-col">
      <h2 className="m-0 border-b border-row px-4 py-3 text-base font-semibold sm:px-5">{title}</h2>
      <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">{children}</ul>
    </Panel>
  );
}

function Row({ share, value, children }: { share: number; value: string; children: ReactNode }) {
  return (
    <li className="flex flex-col gap-1.5 px-4 py-2.5 text-sm sm:px-5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0">{children}</span>
        <span className="flex-shrink-0 font-mono text-xs">{value}</span>
      </div>
      <div aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-panel-2">
        <div className="h-full rounded-full bg-accent-fill" style={{ width: `${share * 100}%` }} />
      </div>
    </li>
  );
}
