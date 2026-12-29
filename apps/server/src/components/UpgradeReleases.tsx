import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { Button, cx, ErrorNote } from "~/components/ui";
import { grabQuasarrFn } from "~/functions/collection.functions";
import type { searchUpgradeFn } from "~/functions/upgrade.functions";
import { localeOf } from "~/lib/i18n";
import { languageName } from "~/lib/library-health";
import { formatName } from "~/lib/library-savings";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

export type Found = Awaited<ReturnType<typeof searchUpgradeFn>>;
type Release = Found["items"][number];

/** What one search is for. */
export type Target = { key: string; label: string; titleId: number; category: "tv" | "movies"; season?: number; episode?: number };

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

export const languagesText = (list: string[], locale: string) =>
  list.map((l) => (l === "und" ? m.library_noLanguage() : languageName(l, locale))).join(", ");

/** The verdict in a sentence, the first thing said of a release. */
function verdictText({ verdict }: Release, wanted: string, locale: string): string {
  const { kind, why, from = "?", to = "?" } = verdict;
  if (kind === "large") return m.upgrade_veryLarge();
  const language = languageName(wanted, locale);
  switch (why) {
    case "resolution":
      return m.upgrade_betterResolution({ from, to });
    case "source":
      return m.upgrade_betterSource({ from, to });
    case "language":
      return m.upgrade_betterLanguage({ language });
    case "repaired":
      return m.upgrade_betterRepaired();
    case "notCam":
      return m.upgrade_betterNotCam();
    case "lessCompressed":
      return m.upgrade_betterCompressed();
    case "losesLanguage":
      return m.upgrade_unclearLosesLanguage({ to });
    case "noLanguage":
      return m.upgrade_unclearNoLanguage({ to, language });
    case "unknown":
      return m.upgrade_unclearUnknown();
    case "lower":
      return m.upgrade_noGainLower({ to });
    case "lessLanguage":
      return m.upgrade_noGainLanguage();
    case "same":
      return m.upgrade_noGainSame({ to });
    case "cam":
      return m.upgrade_carefulCam();
    case "threeD":
      return m.upgrade_unsureThreeD();
    case "dubbed":
      return m.upgrade_unsureDubbed();
    case "screener":
      return m.upgrade_unsureScreener();
    case "altered":
      return m.upgrade_unsureAltered();
    case "wrongTitle":
      return m.upgrade_carefulTitle();
    case "wrongSeason":
      return m.upgrade_carefulSeason();
    case "wrongEpisode":
      return m.upgrade_carefulEpisode();
  }
}

const TONES = { better: "text-ok", large: "text-ok", unknown: "text-accent", notBetter: "text-muted", caution: "text-danger" };

/** A release next to what is there, property by property. */
function Comparison({ release, present }: { release: Release; present: Found["present"] }) {
  const locale = localeOf();
  if (!release.compare) return null;
  const values: Record<keyof typeof PROPERTIES, [string | undefined, string | undefined]> = {
    resolution: [release.resolution, present.resolution],
    language: [languagesText(release.languages, locale), present.languages && languagesText(present.languages, locale)],
    source: [release.source, present.source],
    codec: [release.videoCodec && formatName(release.videoCodec), present.videoCodec && formatName(present.videoCodec)],
    size: [release.sizeBytes === null ? undefined : formatBytes(release.sizeBytes, locale), formatBytes(present.size, locale)],
  };
  return (
    <details className="text-xs">
      <summary className="inline-flex cursor-pointer items-center text-accent pointer-coarse:min-h-11">{m.upgrade_compare()}</summary>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 py-1">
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
    </details>
  );
}

/** What Quasarr found, unfolded under its row: a verdict, the name, what it is and a button to load it. */
export function UpgradeReleases(props: {
  target: Target;
  search: { isPending: boolean; error: unknown; data?: Found };
  wanted: string;
  /** A download was asked for: the list shows it from now on. */
  onLoaded: () => void;
}) {
  const { search, target } = props;
  const qc = useQueryClient();
  const locale = localeOf();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const [grabbed, setGrabbed] = useState<string>();
  const grab = useMutation({
    mutationFn: (rel: { id: string; title: string }) =>
      grabQuasarrFn({
        data: {
          titleId: target.titleId,
          season: target.season,
          episode: target.episode,
          wish: true,
          releaseId: rel.id,
          title: rel.title,
          category: target.category,
        },
      }),
    onSuccess: async (_, rel) => {
      setGrabbed(rel.id);
      await qc.invalidateQueries({ queryKey: ["library", "upgrade", "arrivals"] });
      void qc.invalidateQueries({ queryKey: ["quasarr", "downloads"] });
      props.onLoaded();
    },
  });
  const items = search.data?.items ?? [];
  // The filled button only for the best one that is really better
  const main = items.find((r) => r.verdict.kind === "better" || r.verdict.kind === "large")?.id;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2 px-3 pt-1 pb-4 sm:px-5">
      <h3 ref={heading} id={headingId} tabIndex={-1} className="m-0 scroll-my-24 text-sm font-semibold outline-none">
        {m.settings_quasarr()}: {target.label}
      </h3>
      <p role="status" className="m-0 text-[13px] text-muted empty:hidden">
        {search.isPending
          ? m.quasarr_searching()
          : search.data && (items.length ? m.upgrade_found({ n: items.length }) : m.quasarr_noResults())}
      </p>
      <ErrorNote error={search.error ?? grab.error} />
      {search.data && <p className="m-0 text-xs text-muted">{m.upgrade_promise()}</p>}
      {search.data && !search.data.complete && (
        <p role="status" className="m-0 rounded-lg bg-panel-2 px-3 py-2 text-xs text-accent">
          {m.quasarr_partialResults()}
        </p>
      )}
      {items.length > 0 && (
        <ul className="m-0 flex list-none flex-col p-0">
          {items.map((rel) => (
            <li key={rel.id} className="flex flex-wrap items-start gap-x-4 gap-y-1.5 border-t border-btn-line py-2.5">
              <div className="flex min-w-0 flex-grow basis-64 flex-col items-start gap-0.5">
                <span className={cx("text-sm font-medium", TONES[rel.verdict.kind])}>{verdictText(rel, props.wanted, locale)}</span>
                <span className="font-mono text-xs text-muted [overflow-wrap:anywhere]">{rel.title}</span>
                <Comparison release={rel} present={search.data!.present} />
              </div>
              <span className="flex basis-48 flex-wrap gap-x-2 text-[13px] text-soft">
                <span>{[rel.resolution, rel.source, languagesText(rel.languages, locale)].filter(Boolean).join(", ") || "–"}</span>
                {rel.sourceKey && <span className="font-mono text-xs text-muted">[{rel.sourceKey}]</span>}
              </span>
              <span className="min-w-16 text-right text-[13px] whitespace-nowrap text-soft">
                {rel.sizeBytes === null ? "–" : formatBytes(rel.sizeBytes, locale)}
              </span>
              <Button
                size="sm"
                variant={rel.id === main ? "accent" : "ghost"}
                aria-label={m.upgrade_loadName({ name: rel.title })}
                disabled={grabbed === rel.id || grab.isPending}
                onClick={() => grab.mutate(rel)}
              >
                {grabbed === rel.id ? m.upgrade_loaded() : m.upgrade_load()}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
