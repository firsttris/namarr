import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { getSources } from "~/functions/rename.functions";
import { num } from "~/lib/format";
import { localeOf } from "~/lib/i18n";
import { dirOf, isPicked, type Picked, type Selection, togglePick } from "~/lib/rename-view";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";
import type { SourceEntry } from "~/server/rename.server";
import { Button, cx, ErrorNote, inputClass, segmentClass, segmentGroupClass } from "../ui";
import { LinkButton, Tick } from "./ui";

type Props = {
  selection: Selection;
  onChange: (selection: Selection) => void;
  /** The folder shown first; without it the first of the allowed folders. */
  start?: string;
  /** Inside a fold-out: a list of fixed height, one line per entry. */
  compact?: boolean;
};

const countsOf = (e: SourceEntry): Picked => ({
  path: e.path,
  video: e.video,
  audio: e.audio,
  other: e.other,
  archive: e.archive,
  companion: e.companion,
});

function whatOf(e: SourceEntry): string {
  const more = e.more ? "+" : "";
  const parts = [
    e.video && (e.season !== undefined ? m.rename_episodes : m.rename_videos)({ n: num(e.video) + more, count: e.video }),
    e.audio && m.rename_songs({ n: num(e.audio) + more, count: e.audio }),
    e.other && m.rename_others({ n: num(e.other) + more, count: e.other }),
    e.archive && !e.video && m.rename_packed(),
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : m.rename_empty();
}

function titleOf(e: SourceEntry): string {
  // A single file is known by its name; a folder by the title its name says
  if (!e.title || !e.dir) return e.name;
  return e.season !== undefined ? m.rename_titleSeason({ title: e.title, season: e.season }) : e.year ? `${e.title} (${e.year})` : e.title;
}

const dayOf = (ms: number) => new Intl.DateTimeFormat(localeOf(), { day: "2-digit", month: "2-digit" }).format(ms);

/** Folders and files with ticks: several of them, from several folders, make one run. */
export function PickFiles({ selection, onChange, start, compact }: Props) {
  const [path, setPath] = useState(start);
  const [q, setQ] = useState("");
  const roots = useQuery({ queryKey: ["sources", ""], queryFn: () => getSources({ data: {} }) });
  const at = path ?? roots.data?.roots[0];
  const list = useQuery({
    queryKey: ["sources", at],
    queryFn: () => getSources({ data: { path: at } }),
    enabled: at !== undefined,
    retry: false,
  });
  const listed = list.data?.entries ?? [];
  // What goes with a video is no choice of its own
  const entries = listed.filter((e) => !e.companion);
  const current = list.data?.path ?? at;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = entries.filter((e) => words.every((w) => `${e.name} ${e.title ?? ""}`.toLowerCase().includes(w)));
  const root = (roots.data?.roots ?? [])
    .filter((r) => current === r || current?.startsWith(r.endsWith("/") ? r : `${r}/`))
    .sort((a, b) => b.length - a.length)[0];
  const up = current && root && current !== root ? dirOf(current).slice(0, -1) : undefined;
  const open = (to: string) => {
    setPath(to);
    setQ("");
  };
  const qc = useQueryClient();
  const toggle = async (e: SourceEntry) => {
    // Out of a ticked folder: everything else in it stays ticked, so each level down to here has to be known
    const listings = new Map<string, Picked[]>();
    let folder = [...selection.keys()].find((f) => e.path.startsWith(`${f}/`));
    while (folder !== undefined) {
      const at: string = folder;
      const level = await qc.ensureQueryData({ queryKey: ["sources", at], queryFn: () => getSources({ data: { path: at } }) });
      listings.set(at, level.entries.map(countsOf));
      folder = level.entries.find((c) => c.dir && e.path.startsWith(`${c.path}/`))?.path;
    }
    onChange(togglePick(selection, countsOf(e), listings));
  };
  const all = () => {
    if (selection.size) return onChange(new Map());
    onChange(new Map(shown.filter((e) => e.video + e.audio + e.other + e.archive > 0).map((e) => [e.path, countsOf(e)])));
  };

  if (roots.data && !roots.data.roots.length)
    return (
      <p className="m-0 p-4 text-sm text-muted">
        {m.folders_noRoots()}{" "}
        <Link to="/settings" search={{ tab: "folders" }}>
          {m.folders_setRoots()}
        </Link>
      </p>
    );

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-3 sm:px-5">
        <div role="group" aria-label={m.folders_roots()} className={cx(segmentGroupClass(), "flex-wrap")}>
          {(roots.data?.roots ?? []).map((r) => (
            <button key={r} type="button" aria-pressed={r === root} title={r} onClick={() => open(r)} className={segmentClass(r === root)}>
              {r.split("/").filter(Boolean).at(-1) ?? r}
            </button>
          ))}
        </div>
        {up && (
          <Button size="sm" onClick={() => open(up)}>
            {m.folders_up()}
          </Button>
        )}
        <span className="flex-grow" />
        <LinkButton onClick={all}>{selection.size ? m.rename_tickNone() : m.rename_tickAll()}</LinkButton>
        <input
          type="search"
          aria-label={m.common_search()}
          placeholder={m.common_search()}
          spellCheck={false}
          autoComplete="off"
          className={cx(inputClass, "h-11 flex-[0_1_14rem]")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {up && (
        <div aria-current="location" className="px-4 pt-2 font-mono text-xs text-muted [overflow-wrap:anywhere] sm:px-5">
          {current}
        </div>
      )}
      <ErrorNote error={list.error ?? roots.error} />
      {list.isPending && !list.error && (
        <p role="status" className="m-0 p-4 text-sm text-muted">
          {m.folders_loading()}
        </p>
      )}
      <ul aria-label={m.folders_contents()} className={cx("m-0 list-none p-0", compact && "max-h-80 overflow-y-auto overscroll-contain")}>
        {list.data && !shown.length && <li className="px-5 py-3 text-sm text-muted">{m.folders_empty()}</li>}
        {shown.map((e) => {
          const on = isPicked(selection, e.path);
          const nothing = !(e.video + e.audio + e.other + e.archive);
          return (
            <li
              key={e.path}
              className={cx("flex border-b border-row [content-visibility:auto] [contain-intrinsic-size:auto_60px]", on && "bg-active/40")}
            >
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                aria-label={e.name}
                disabled={nothing}
                onClick={() => void toggle(e)}
                className="flex min-h-12 min-w-0 flex-auto cursor-pointer flex-wrap items-center gap-x-4 gap-y-1 border-0 bg-transparent py-2 pr-2 pl-4 text-left text-ink hover:bg-hover disabled:cursor-default disabled:opacity-60 sm:pl-5"
              >
                <Tick state={on} />
                <span className="min-w-0 flex-[1_1_12rem]">
                  <span className="block text-sm font-medium [overflow-wrap:anywhere]">{compact ? e.name : titleOf(e)}</span>
                  {!compact && e.dir && e.title && titleOf(e) !== e.name && (
                    <span className="block font-mono text-xs text-dim [overflow-wrap:anywhere]">{e.name}</span>
                  )}
                </span>
                <span className="text-[13px] text-soft sm:w-40">{whatOf(e)}</span>
                <span className="text-right text-[13px] text-muted sm:w-20">{e.size ? formatBytes(e.size, localeOf()) : ""}</span>
                {!compact && <span className="text-right text-[13px] text-muted max-sm:hidden sm:w-14">{dayOf(e.mtime)}</span>}
              </button>
              {e.dir ? (
                <button
                  type="button"
                  aria-label={m.rename_openFolder({ name: e.name })}
                  // By the second click of a double-click the list already shows the opened folder: it would hit a folder in there
                  onClick={(ev) => ev.detail < 2 && open(e.path)}
                  className="w-12 flex-none cursor-pointer border-0 bg-transparent text-lg text-muted hover:bg-hover hover:text-strong"
                >
                  <span aria-hidden="true">›</span>
                </button>
              ) : (
                <span className="w-12 flex-none" />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
