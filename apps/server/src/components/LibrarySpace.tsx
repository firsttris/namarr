import { FORMATS, type Format } from "@namarr/core/convert/options";
import { Link, useNavigate } from "@tanstack/react-router";
import { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronIcon } from "~/components/icons";
import { Button, cx, Panel, segmentClass, segmentGroupClass } from "~/components/ui";
import { num } from "~/lib/format";
import { localeOf } from "~/lib/i18n";
import { formatName } from "~/lib/library-savings";
import {
  arcLabel,
  arcPath,
  LINE,
  labelCandidates,
  type Others,
  type SizeRange,
  type Space,
  type SpaceNode,
  shade,
  sunburst,
} from "~/lib/library-space";
import { type Part, selection, type Tally, tally, type Verdict, verdict } from "~/lib/library-storage";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

const PAGE = 25;
const LARGEST = 8;
const HOLE = 62;
const EDGE = 178;
const HUE = { movie: "var(--color-accent-fill)", series: "var(--color-info)", root: "var(--color-muted)" };
const tint = (color: string, share: number) => `color-mix(in srgb, ${color} ${share}%, var(--color-panel))`;
const OTHER = tint("var(--color-muted)", 25);
/** Black or white, whichever reads on that fill: the browser knows how light it is in the theme. An old one that does not shows no labels. */
const textOn = (fill: string) => `oklch(from ${fill} clamp(0, (0.57 - l) * 1000, 1) 0 0)`;
/*
 * Entries that lead somewhere are not underlined: the chevron, the tinted row and the focus ring around it show that.
 * The name is the link and reaches over the whole row, so the row is as large a target as it looks.
 */
export const ROW = "relative flex min-h-13 items-center gap-3 px-4 py-2 text-sm sm:px-5";
export const ROW_LINK = "has-[a:hover,button:hover]:bg-hover";
export const NAME =
  "text-left font-medium text-strong no-underline [overflow-wrap:anywhere] after:absolute after:inset-0 hover:text-strong focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent";
export const BARE = "cursor-pointer border-0 bg-transparent p-0";
const CRUMB = cx(
  BARE,
  "min-h-9 max-w-full rounded-md px-1 text-left font-medium text-accent [overflow-wrap:anywhere] hover:bg-hover pointer-coarse:min-h-11",
);

export const Chevron = () => (
  <span className="flex flex-shrink-0 text-muted">
    <ChevronIcon direction="right" />
  </span>
);

export const FORMAT_NAMES: Record<Format, string> = { h265: "H.265", av1: "AV1" };
/** "ab 10 GB", "7–10 GB", "unter 1 GB": whole numbers, in the unit the sizes are shown in. */
function rangeName({ from, to }: SizeRange, locale: string): string {
  const number = (n: number) => num(n, locale);
  if (to === undefined) return m.storage_atLeast({ size: `${number(from)} GB` });
  if (!from) return m.storage_under({ size: `${number(to)} GB` });
  return `${number(from)}–${number(to)} GB`;
}

/** "165 Filme", or series or seasons, whatever lies in the node. */
/** "165 Filme", or series or seasons, whatever lies in the node. */
function countName(key: string, n: number, locale: string): string {
  const about = { n, shown: num(n, locale) };
  if (key === "/movie") return m.storage_films(about);
  return key === "/series" ? m.storage_shows(about) : m.storage_seasons(about);
}

const REASONS = { dv: "Dolby Vision", hdr10plus: "HDR10+" };

/** What converting would do, as it stands under a size. */
export function verdictText(v: Verdict, size: (bytes: number) => string): string {
  if (v.kind === "saves") return m.storage_saves({ size: size(v.bytes) });
  if (v.kind === "protected") return m.storage_protected({ reasons: v.reasons.map((r) => REASONS[r]).join(", ") });
  if (v.kind === "unread") return m.storage_unread();
  return v.kind === "unestimated" ? m.storage_unestimated() : m.storage_fine();
}

/** The real width of a label, once there is a browser to measure it; before that nothing is written into the rings. */
function useMeasure() {
  const [measure, setMeasure] = useState<(text: string) => number>();
  useEffect(() => {
    let off = false;
    void document.fonts.ready.then(() => {
      const context = document.createElement("canvas").getContext("2d");
      if (off || !context) return;
      context.font = `500 11px ${getComputedStyle(document.body).fontFamily}`;
      setMeasure(() => (text: string) => context.measureText(text).width);
    });
    return () => {
      off = true;
    };
  }, []);
  return measure;
}

/** Where the space is: rings to look and click into, and the same level as a list, which does all of it by keyboard. */
export function LibrarySpace({
  path,
  parts,
  format,
  onFormat,
  space,
  onSpace,
}: {
  /** From the whole library down to the level shown. */
  path: SpaceNode[];
  parts: Map<string, Part>;
  /** What the estimates are for. */
  format: Format;
  onFormat: (format: Format) => void;
  space?: Space;
  onSpace: (space?: Space) => void;
}) {
  const locale = localeOf();
  const navigate = useNavigate();
  const id = useId();
  const size = (bytes: number) => formatBytes(bytes, locale);
  const level = path[path.length - 1]!;
  const parent = path[path.length - 2];

  // Kept per level, so that another level starts at its top again
  const [state, setState] = useState(() => atTop(level.key));
  const at = state.key === level.key ? state : atTop(level.key);
  // The same functions from one hover to the next, so that only the rows that change are drawn again
  const set = useCallback(
    (next: Partial<ReturnType<typeof atTop>>) => setState((was) => ({ ...(was.key === level.key ? was : atTop(level.key)), ...next })),
    [level.key],
  );
  const highlight = useCallback((active: string) => set({ active, focus: "" }), [set]);
  const leave = useCallback(() => set({ active: "", focus: "", marked: "" }), [set]);
  const latest = useRef(onSpace);
  latest.current = onSpace;
  const enter = useCallback((next?: Space) => latest.current(next), []);

  const arcs = sunburst(level);
  const rings = Math.max(1, ...arcs.map((a) => a.depth + 1));
  const width = (EDGE - HOLE) / rings;
  const measure = useMeasure();
  // Every node's colour as its slice has it, so that the list points at the same one
  const colors = new Map<string, string>();
  const paint = (node: SpaceNode, depth: number) => {
    node.children.forEach((child, rank) => {
      colors.set(child.key, tint(HUE[child.kind], shade(level.kind === "root" && depth === 0 ? 0 : rank, Math.min(depth, 2))));
      paint(child, depth + 1);
    });
  };
  paint(level, 0);
  // A group by size is coloured like a node, by its place among the slices; its rows point at it with the same colour
  const fills = new Map<string, string>();
  const ranks = new Map<string, number>();
  for (const a of arcs) {
    const parent = a.other?.parent.key ?? a.key.slice(0, a.key.lastIndexOf("/"));
    const rank = ranks.get(parent) ?? 0;
    ranks.set(parent, rank + 1);
    if (!a.other?.range) continue;
    const fill = tint(HUE[a.kind], shade(rank, Math.min(a.depth, 2)));
    fills.set(a.key, fill);
    for (const node of a.other.nodes) colors.set(node.key, fill);
  }
  const nodes = new Map<string, SpaceNode>();
  const index = (node: SpaceNode) => {
    for (const child of node.children) {
      nodes.set(child.key, child);
      index(child);
    }
  };
  index(level);
  const largest =
    level.kind === "root"
      ? level.children
          .flatMap((k) => k.children)
          .sort((a, b) => b.bytes - a.bytes)
          .slice(0, LARGEST)
      : [];
  const inside = (key: string, of: string) => key === of || key.startsWith(`${of}/`);
  // A row without a slice of its own lights up the one it is part of
  const slice = arcs.find((a) => a.key === at.active);
  const lit = slice ? at.active : (arcs.find((a) => a.other?.nodes.some((n) => n.key === at.active))?.key ?? at.active);
  const other = slice?.other;
  const othersName = ({ range, nodes }: Others) => (range ? rangeName(range, locale) : m.library_spaceOther({ n: nodes.length }));
  const about = nodes.get(at.active) ?? (other ? { name: othersName(other), bytes: other.bytes } : level);
  const aboutParts = nodes.get(at.active)
    ? selection(nodes.get(at.active)!, parts)
    : (other?.nodes.flatMap((n) => selection(n, parts)) ?? selection(level, parts));
  const share = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(about.bytes / level.bytes || 0);

  // A finger has no hover: its first tap shows what a slice is, the second one opens it
  const finger = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (at.focus) list.current?.querySelector<HTMLElement>(`[data-key="${at.focus}"]`)?.focus();
  }, [at.focus]);
  // The button that led here is gone with its level: the focus goes to where we are now
  const here = useRef<HTMLHeadingElement>(null);
  const before = useRef(level.key);
  useEffect(() => {
    if (before.current !== level.key && document.activeElement === document.body) here.current?.focus({ preventScroll: true });
    before.current = level.key;
  }, [level.key]);

  const open = (leaf: NonNullable<SpaceNode["leaf"]>) =>
    navigate({
      to: "/library/$titleId",
      params: { titleId: String(leaf.titleId) },
      search: { from: "storage", space, ...(leaf.season === null ? {} : { season: leaf.season }) },
    });
  const choose = (arc: (typeof arcs)[number]) => {
    if (arc.node) return arc.node.leaf ? void open(arc.node.leaf) : onSpace(arc.node.space);
    // The small ones of this level are in its list; those of a deeper one are a level further in
    if (arc.other.parent !== level) return onSpace(arc.other.parent.space);
    const first = arc.other.nodes[0]!;
    set({ shown: Math.max(at.shown, level.children.indexOf(first) + PAGE), focus: first.key, marked: first.key });
  };

  const row = (n: SpaceNode) => (
    <Row
      key={n.key}
      node={n}
      described={`${id}${n.key}`}
      color={colors.get(n.key)!}
      lit={Boolean(at.active) && (inside(at.active, n.key) || Boolean(other?.nodes.includes(n)))}
      marked={at.marked === n.key}
      parts={parts}
      format={format}
      locale={locale}
      space={space}
      onHighlight={highlight}
      onLeave={leave}
      onSpace={enter}
    />
  );

  return (
    <Panel className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 border-b border-row px-4 py-2 sm:px-5">
        <h2 className="m-0 py-1 text-base font-semibold">{m.library_spaceTitle()}</h2>
        <div className="flex items-center gap-2 text-[13px] text-muted">
          <span id={`${id}-to`}>{m.storage_convertTo()}</span>
          <fieldset aria-labelledby={`${id}-to`} className={cx(segmentGroupClass("sm"), "m-0 self-center")}>
            {FORMATS.map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={format === f}
                onClick={() => onFormat(f)}
                className={cx(segmentClass(format === f, "sm"), "px-4 pointer-coarse:h-11")}
              >
                {FORMAT_NAMES[f]}
              </button>
            ))}
          </fieldset>
        </div>
      </div>
      <nav
        aria-label={m.library_spaceLevels()}
        className="flex flex-wrap items-center gap-x-1 border-b border-row px-3 text-[13px] sm:px-4"
      >
        {path.slice(0, -1).map((n) => (
          <span key={n.key} className="flex min-w-0 items-center gap-x-2">
            <button type="button" className={CRUMB} onClick={() => onSpace(n.space)}>
              {n.name}
            </button>
            <span aria-hidden="true" className="text-muted">
              ›
            </span>
          </span>
        ))}
        <h3
          ref={here}
          tabIndex={-1}
          aria-current="page"
          className="m-0 min-w-0 px-1 py-2 text-[13px] font-semibold [overflow-wrap:anywhere] text-strong"
        >
          {level.name}
        </h3>
        {typeof level.space === "number" && (
          <Link
            to="/library/$titleId"
            params={{ titleId: String(level.space) }}
            search={{ from: "storage", space }}
            className="ml-auto inline-flex min-h-9 items-center gap-1 rounded-md px-1 font-medium no-underline hover:bg-hover pointer-coarse:min-h-11"
          >
            {m.library_spaceOpen()}
            <Chevron />
          </Link>
        )}
      </nav>
      <div className="grid lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
        {level.bytes > 0 && (
          <div className="flex flex-col items-center gap-2 p-4 lg:sticky lg:top-4 lg:self-start">
            <div className="relative aspect-square w-full max-w-[22.5rem]">
              {/* A picture of the list next to it: nothing here is only in the chart, and it takes no tab stop */}
              <svg viewBox="-180 -180 360 360" aria-hidden="true" className="h-full w-full">
                {arcs.map((a) => {
                  const inner = HOLE + a.depth * width;
                  const fill = a.other ? (fills.get(a.key) ?? OTHER) : colors.get(a.key)!;
                  const write = (candidates: string[][]) => measure && arcLabel(candidates, inner, inner + width, a.from, a.to, measure);
                  // A range of sizes is short already: turned round the ring before it is given up for a bare number
                  const label = a.other?.range
                    ? (write([[othersName(a.other), countName(a.other.parent.key, a.other.nodes.length, locale)], [othersName(a.other)]]) ??
                      write([[`+${num(a.other.nodes.length, locale)}`]]))
                    : write(
                        labelCandidates(
                          a.node?.name ?? othersName(a.other!),
                          size(a.node?.bytes ?? a.other!.bytes),
                          a.node ? a.node.short : `+${a.other!.nodes.length}`,
                        ),
                      );
                  return (
                    // biome-ignore lint/a11y/noStaticElementInteractions: the list next to the chart does the same by keyboard
                    <g
                      key={a.key}
                      data-arc={a.key}
                      onPointerDown={(e) => {
                        finger.current = e.pointerType === "touch";
                      }}
                      onClick={() => (finger.current && at.active !== a.key ? highlight(a.key) : choose(a))}
                      onPointerEnter={(e) => e.pointerType === "mouse" && highlight(a.key)}
                      onPointerLeave={(e) => e.pointerType === "mouse" && highlight("")}
                      className={cx(
                        "cursor-pointer transition-opacity motion-reduce:transition-none",
                        lit && !inside(a.key, lit) && !inside(lit, a.key) && "opacity-40",
                      )}
                    >
                      <path
                        d={arcPath(inner, inner + width, a.from, a.to)}
                        style={{
                          fill,
                          fillRule: "evenodd",
                          stroke: a.key === lit ? "var(--color-strong)" : "var(--color-panel)",
                          strokeWidth: a.key === lit ? 2 : 1.5,
                        }}
                      />
                      {label && (
                        <text
                          transform={`translate(${label.x} ${label.y}) rotate(${label.rotate})`}
                          className="hidden text-[11px] font-medium supports-[color:oklch(from_red_l_c_h)]:min-[360px]:inline"
                          // As styles: the build writes the camel-cased attributes out as they are
                          style={{ fill: textOn(fill), textAnchor: "middle", dominantBaseline: "central" }}
                        >
                          {label.lines.map((line, i) => (
                            <tspan key={line} x="0" y={(i - (label.lines.length - 1) / 2) * LINE}>
                              {line}
                            </tspan>
                          ))}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>
              <Middle
                name={about.name}
                size={size(about.bytes)}
                saves={verdictText(verdict(tally(aboutParts, format)), size)}
                // Of a group by size, how many are in it says more than its share
                share={about === level ? undefined : other?.range ? countName(other.parent.key, other.nodes.length, locale) : share}
                up={parent && (() => onSpace(parent.space))}
                label={parent && m.library_spaceUp({ name: parent.name })}
              />
            </div>
            {level.kind === "root" && (
              <ul className="m-0 flex list-none flex-wrap justify-center gap-x-4 p-0 text-xs text-muted">
                {level.children.map((n) => (
                  <li key={n.key} className="flex items-center gap-1.5">
                    <Swatch color={colors.get(n.key)!} />
                    {n.name}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div ref={list} className="flex min-w-0 flex-col border-row max-lg:border-t lg:border-l">
          <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">{level.children.slice(0, at.shown).map(row)}</ul>
          {largest.length > 0 && (
            <>
              <h3 className="m-0 border-y border-row bg-panel-2 px-4 py-2 text-[13px] font-semibold text-muted sm:px-5">
                {m.library_spaceLargest()}
              </h3>
              <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">{largest.map(row)}</ul>
            </>
          )}
          {level.children.length > at.shown && (
            <div className="flex flex-wrap items-center gap-3 border-t border-row px-4 py-2.5 text-xs text-muted sm:px-5">
              <Button size="sm" onClick={() => set({ shown: at.shown + 100, focus: level.children[at.shown]!.key })}>
                {m.library_spaceMore()}
              </Button>
              <span>{m.library_spaceShown({ shown: num(at.shown, locale), total: num(level.children.length, locale) })}</span>
            </div>
          )}
        </div>
      </div>
    </Panel>
  );
}

const atTop = (key: string) => ({ key, active: "", shown: PAGE, focus: "", marked: "" });

/** The film a click on the rings jumped to, marked as keyboard focus is: after a mouse click the browser shows none. */
const MARK = "after:outline-2 after:-outline-offset-2 after:outline-accent after:outline-solid";

/** One entry of the list. Memoised: a few thousand of them, and the pointer moves over one. */
const Row = memo(function Row(props: {
  node: SpaceNode;
  described: string;
  color: string;
  lit: boolean;
  marked: boolean;
  parts: Map<string, Part>;
  format: Format;
  locale: string;
  space?: Space;
  onHighlight: (key: string) => void;
  onLeave: () => void;
  onSpace: (space?: Space) => void;
}) {
  const { node: n, described, parts, format, locale, space, onHighlight, onLeave, onSpace } = props;
  const size = (bytes: number) => formatBytes(bytes, locale);
  const own = tally(selection(n, parts), format);
  const result = verdict(own);
  const on = {
    "data-key": n.key,
    "aria-describedby": described,
    onMouseEnter: () => onHighlight(n.key),
    onMouseLeave: () => onHighlight(""),
    onFocus: () => onHighlight(n.key),
    onBlur: onLeave,
  };
  const name = cx(NAME, "block", props.marked && MARK);
  return (
    <li className={cx(ROW, ROW_LINK, props.lit && "bg-hover")}>
      <Swatch color={props.color} />
      <span id={described} className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3">
        <span className="min-w-0 flex-1 basis-32">
          {n.leaf ? (
            <Link
              {...on}
              to="/library/$titleId"
              params={{ titleId: String(n.leaf.titleId) }}
              search={{ from: "storage", space, ...(n.leaf.season === null ? {} : { season: n.leaf.season }) }}
              className={name}
            >
              {n.name}
            </Link>
          ) : (
            <button {...on} type="button" onClick={() => onSpace(n.space)} className={cx(BARE, name)}>
              {n.name}
            </button>
          )}
          <span className="block text-xs text-muted">{under(n, own, locale)}</span>
        </span>
        <span className="ml-auto text-right">
          <span className="block font-mono text-xs">{size(n.bytes)}</span>
          <span className={cx("block text-xs", result.kind === "saves" ? "text-accent" : "text-muted")}>{verdictText(result, size)}</span>
        </span>
      </span>
      <Chevron />
    </li>
  );
});

/** The line under a name: what is in it. */
function under(n: SpaceNode, own: Tally, locale: string): string {
  if (n.key === "/movie" || n.key === "/series") return countName(n.key, n.children.length, locale);
  if (n.space !== undefined) return m.storage_seasons({ n: n.children.length });
  if (n.kind === "series") return m.storage_fileCount({ n: n.files, shown: num(n.files, locale) });
  const known = [...own.resolutions.map((r) => r.key), ...own.formats.map((f) => formatName(f.key))].filter(Boolean);
  if (n.files > 1) known.push(m.storage_fileCount({ n: n.files, shown: num(n.files, locale) }));
  return known.join(" · ");
}

const Swatch = ({ color }: { color: string }) => (
  <span aria-hidden="true" className="h-2.5 w-2.5 flex-shrink-0 rounded-sm" style={{ background: color }} />
);

/** The name and size in the hole of the rings; below the top level it leads back up. */
function Middle(props: { name: string; size: string; saves: string; share?: string; up?: () => void; label?: string }) {
  const { name, size, saves, share, up, label } = props;
  const inner = (
    <>
      <span className={cx("max-w-full text-xs [overflow-wrap:anywhere] text-muted", share ? "line-clamp-1" : "line-clamp-2")}>{name}</span>
      <span className="text-base font-semibold text-strong">{size}</span>
      {/* The number stays with its unit where the line has to break */}
      <span className="line-clamp-2 max-w-full text-[11px] leading-tight text-accent">{saves.replace(/ (?=\S?B$)/, "\u00a0")}</span>
      {share ? (
        <span className="text-xs text-muted">{share}</span>
      ) : (
        up && (
          <span aria-hidden="true" className="text-xs text-accent">
            ↑
          </span>
        )
      )}
    </>
  );
  // The hole, in percent of the chart
  const place =
    "absolute top-1/2 left-1/2 flex aspect-square w-[34%] -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full text-center";
  return up ? (
    <button type="button" onClick={up} title={label} className={cx(place, "cursor-pointer border-0 bg-transparent p-0.5 hover:bg-hover")}>
      <span className="sr-only">{label}: </span>
      {inner}
    </button>
  ) : (
    <div className={cx(place, "pointer-events-none p-0.5")}>{inner}</div>
  );
}
