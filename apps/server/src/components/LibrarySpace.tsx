import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Button, cx, Panel } from "~/components/ui";
import type { getLibraryOverview } from "~/functions/collection.functions";
import { num } from "~/lib/format";
import { localeOf } from "~/lib/i18n";
import {
  arcLabel,
  arcPath,
  LINE,
  labelCandidates,
  type Space,
  type SpaceNode,
  shade,
  spacePath,
  spaceTree,
  sunburst,
} from "~/lib/library-space";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

type Title = Awaited<ReturnType<typeof getLibraryOverview>>["titles"][number];

const PAGE = 25;
const LARGEST = 8;
const HOLE = 62;
const EDGE = 178;
const HUE = { movie: "var(--color-accent-fill)", series: "var(--color-info)", root: "var(--color-muted)" };
const tint = (color: string, share: number) => `color-mix(in srgb, ${color} ${share}%, var(--color-panel))`;
const OTHER = tint("var(--color-muted)", 25);
/** Black or white, whichever reads on that fill: the browser knows how light it is in the theme. An old one that does not shows no labels. */
const textOn = (fill: string) => `oklch(from ${fill} clamp(0, (0.57 - l) * 1000, 1) 0 0)`;
const LINK = "max-w-full [overflow-wrap:anywhere] text-left font-medium text-strong pointer-coarse:py-3";
const BUTTON = cx(LINK, "cursor-pointer border-0 bg-transparent p-0 underline underline-offset-[0.18em] hover:text-accent");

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
export function LibrarySpace({ titles, space, onSpace }: { titles: Title[]; space?: Space; onSpace: (space?: Space) => void }) {
  const locale = localeOf();
  const navigate = useNavigate();
  const size = (bytes: number) => formatBytes(bytes, locale);
  const root = spaceTree(titles, {
    root: m.library_title(),
    movie: m.library_kindMovies(),
    series: m.library_kindSeries(),
    season: (n) => (n === null ? m.library_spaceNoSeason() : m.library_season({ n })),
  });
  const path = spacePath(root, space);
  const level = path[path.length - 1]!;
  const parent = path[path.length - 2];

  // Kept per level, so that another level starts at its top again
  const [state, setState] = useState({ key: level.key, active: "", shown: PAGE, focus: "" });
  const at = state.key === level.key ? state : { key: level.key, active: "", shown: PAGE, focus: "" };
  const set = (next: Partial<typeof state>) => setState({ ...at, ...next });
  const highlight = (active: string) => set({ active, focus: "" });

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
  const lit = !at.active || arcs.some((a) => a.key === at.active) ? at.active : at.active.replace(/[^/]*$/, "~");
  const other = arcs.find((a) => a.key === at.active)?.other;
  const about = nodes.get(at.active) ?? (other ? { name: m.library_spaceOther({ n: other.nodes.length }), bytes: other.bytes } : level);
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
    set({ shown: Math.max(at.shown, level.children.indexOf(first) + PAGE), focus: first.key });
  };

  const row = (n: SpaceNode) => {
    const on = {
      "data-key": n.key,
      onMouseEnter: () => highlight(n.key),
      onMouseLeave: () => highlight(""),
      onFocus: () => highlight(n.key),
      onBlur: () => highlight(""),
    };
    return (
      <li
        key={n.key}
        className={cx(
          "flex flex-col gap-1.5 px-4 py-2.5 text-sm sm:px-5",
          at.active && (inside(at.active, n.key) || Boolean(other?.nodes.includes(n))) && "bg-hover",
        )}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="flex min-w-0 items-baseline gap-2">
            <Swatch color={colors.get(n.key)!} />
            <span className="min-w-0">
              {n.leaf ? (
                <Link
                  {...on}
                  to="/library/$titleId"
                  params={{ titleId: String(n.leaf.titleId) }}
                  search={{ from: "storage", space, ...(n.leaf.season === null ? {} : { season: n.leaf.season }) }}
                  className={LINK}
                >
                  {n.name}
                </Link>
              ) : (
                <button {...on} type="button" onClick={() => onSpace(n.space)} className={BUTTON}>
                  {n.name}
                </button>
              )}
              {n.files > 1 && <span className="ml-2 inline-block text-xs text-muted">{m.library_fileCount({ n: n.files })}</span>}
            </span>
          </span>
          <span className="ml-auto flex-shrink-0 font-mono text-xs">{size(n.bytes)}</span>
        </div>
        <div aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-panel-2">
          <div className="h-full rounded-full" style={{ width: `${(n.bytes / level.bytes) * 100 || 0}%`, background: colors.get(n.key) }} />
        </div>
      </li>
    );
  };

  return (
    <Panel className="flex flex-col">
      <div className="flex flex-col gap-1 border-b border-row px-4 py-3 sm:px-5">
        <h2 className="m-0 text-base font-semibold">{m.library_spaceTitle()}</h2>
        <nav aria-label={m.library_spaceLevels()} className="flex flex-wrap items-center gap-x-2 text-[13px]">
          {path.slice(0, -1).map((n) => (
            <span key={n.key} className="flex min-w-0 items-center gap-x-2">
              <button type="button" className={BUTTON} onClick={() => onSpace(n.space)}>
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
            className="m-0 min-w-0 py-1 text-[13px] font-semibold [overflow-wrap:anywhere] text-strong"
          >
            {level.name}
          </h3>
          {typeof level.space === "number" && (
            <Link
              to="/library/$titleId"
              params={{ titleId: String(level.space) }}
              search={{ from: "storage", space }}
              className="ml-auto pointer-coarse:py-3"
            >
              {m.library_spaceOpen()} →
            </Link>
          )}
        </nav>
      </div>
      <div className="grid lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
        {level.bytes > 0 && (
          <div className="flex flex-col items-center gap-2 p-4 lg:sticky lg:top-4 lg:self-start">
            <div className="relative aspect-square w-full max-w-[22.5rem]">
              {/* A picture of the list next to it: nothing here is only in the chart, and it takes no tab stop */}
              <svg viewBox="-180 -180 360 360" aria-hidden="true" className="h-full w-full">
                {arcs.map((a) => {
                  const inner = HOLE + a.depth * width;
                  const fill = a.other ? OTHER : colors.get(a.key)!;
                  const name = a.node?.name ?? m.library_spaceOther({ n: a.other!.nodes.length });
                  const candidates = labelCandidates(
                    name,
                    size(a.node?.bytes ?? a.other!.bytes),
                    a.node ? a.node.short : `+${a.other!.nodes.length}`,
                  );
                  const label = measure && arcLabel(candidates, inner, inner + width, a.from, a.to, measure);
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
                share={about === level ? undefined : share}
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

const Swatch = ({ color }: { color: string }) => (
  <span aria-hidden="true" className="h-2.5 w-2.5 flex-shrink-0 rounded-sm" style={{ background: color }} />
);

/** The name and size in the hole of the rings; below the top level it leads back up. */
function Middle(props: { name: string; size: string; share?: string; up?: () => void; label?: string }) {
  const { name, size, share, up, label } = props;
  const inner = (
    <>
      <span className="line-clamp-2 max-w-full text-xs [overflow-wrap:anywhere] text-muted">{name}</span>
      <span className="text-base font-semibold text-strong">{size}</span>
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
    "absolute top-1/2 left-1/2 flex aspect-square w-[32%] -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full text-center";
  return up ? (
    <button type="button" onClick={up} title={label} className={cx(place, "cursor-pointer border-0 bg-transparent p-1 hover:bg-hover")}>
      <span className="sr-only">{label}: </span>
      {inner}
    </button>
  ) : (
    <div className={cx(place, "pointer-events-none p-1")}>{inner}</div>
  );
}
