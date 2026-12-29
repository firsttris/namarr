// biome-ignore-all lint/a11y/noRedundantRoles: a table laid out as blocks on a phone loses its roles in some browsers
// biome-ignore-all lint/a11y/useSemanticElements: the same
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import { Button, cx, ErrorNote, Panel, PathName, Select, StatusNote, splitPath, tileStyle } from "~/components/ui";
import { deleteBackupsFn, getTrash, keepBackups, restoreTrashFn } from "~/functions/check.functions";
import { BACKUP_DAYS } from "~/lib/constants";
import { num } from "~/lib/format";
import { localeOf, useLocalize } from "~/lib/i18n";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

type Trash = Awaited<ReturnType<typeof getTrash>>;
type Entry = Trash["entries"][number];

type SortKey = "title" | "why" | "at" | "size";

const two = (n: number) => String(n).padStart(2, "0");

export function titleOf(e: Entry): string {
  const year = e.year ? ` (${e.year})` : "";
  if (!e.series) return `${e.title}${year}`;
  if (e.videos === 1 && e.season !== null && e.episodes.length) {
    return `${e.title}, S${two(e.season)}${e.episodes.map((n) => `E${two(n)}`).join("")}`;
  }
  return e.season === null ? e.title : m.trash_season({ title: e.title, season: e.season });
}

/** "Film und 4 Dateien dazu", "8 Folgen, 480p" */
export function contentOf(e: Entry): string {
  if (!e.videos) return e.files.length === 1 ? splitPath(e.files[0]!.name).file : m.library_fileCount({ n: e.files.length });
  const what = e.series
    ? e.videos === 1
      ? m.trash_episode()
      : m.trash_episodes({ n: e.videos })
    : e.videos === 1
      ? m.library_kindMovieOne()
      : m.library_fileCount({ n: e.videos });
  if (e.others) return m.trash_with({ what, n: e.others });
  return [what, e.quality].filter(Boolean).join(", ");
}

const WHY = {
  deleted: m.trash_deleted,
  replaced: m.trash_replaced,
  duplicate: m.trash_duplicate,
  tracks: m.trash_tracks,
  chapters: m.trash_chapters,
  converted: m.trash_converted,
  retimed: m.trash_retimed,
  retagged: m.trash_retagged,
  info: m.trash_info,
  subtitle: m.trash_subtitle,
} as const;

const protectedOf = (e: Entry) => e.files.filter((f) => f.protected).length;
const deletableOf = (e: Entry) => e.files.filter((f) => !f.protected);
/** What deleting them frees: a file another name holds too frees nothing. */
const sizeOf = (files: Entry["files"]) => files.reduce((n, f) => n + f.frees, 0);

const STAYS = {
  lastCopy: m.trash_lastCopy,
  noCopy: m.trash_lastCopyDuplicate,
  damaged: m.trash_newDamaged,
  linked: m.trash_stayLinked,
  busy: m.trash_stayBusy,
  changed: m.trash_stayChanged,
} as const;

/** What happened: of removed tracks, which kind it was where it was only one. */
function whyOf(e: Entry): string {
  if (e.why === "tracks" && e.removed) {
    if (!e.removed.audio) return m.trash_subtitle();
    if (e.removed.subtitles) return m.trash_tracksBoth();
  }
  return WHY[e.why]();
}

/** The line under "what was": only what is known, and for what stays why it does. */
function moreOf(e: Entry, locale: string): { text: string; warn: boolean } {
  const held = e.files.filter((f) => f.why);
  if (held.length) {
    const why = [...new Set(held.map((f) => STAYS[f.why!]()))].join(" ");
    return { text: held.length < e.files.length ? `${m.trash_partly({ n: held.length })} ${why}` : why, warn: true };
  }
  if (e.why === "replaced") return { text: e.by ? m.trash_by({ by: e.by }) : "", warn: false };
  if (e.why === "duplicate") return { text: m.trash_otherThere(), warn: false };
  if (e.why === "converted" && e.now !== null) return { text: m.trash_now({ size: formatBytes(e.now, locale) }), warn: false };
  if (e.removed) {
    const { audio, subtitles } = e.removed;
    return {
      text: [audio ? m.trash_audioTracks({ n: audio }) : "", subtitles ? m.trash_subtitleTracks({ n: subtitles }) : ""]
        .filter(Boolean)
        .join(", "),
      warn: false,
    };
  }
  return { text: "", warn: false };
}

/** "heute", "gestern", "26.12." */
function sinceText(at: number, locale: string, now = new Date()): string {
  const date = new Date(at);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(date) - midnight(now)) / 86_400_000);
  if (days === 0 || days === -1) return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day");
  return new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

export function sortEntries(entries: Entry[], key: SortKey, up: boolean, locale: string): Entry[] {
  const words = new Intl.Collator(locale, { numeric: true });
  const by: Record<SortKey, (a: Entry, b: Entry) => number> = {
    title: (a, b) => words.compare(titleOf(a), titleOf(b)),
    why: (a, b) => words.compare(whyOf(a), whyOf(b)),
    at: (a, b) => a.at - b.at,
    size: (a, b) => a.size - b.size,
  };
  return [...entries].sort((a, b) => by[key](a, b) * (up ? 1 : -1) || b.at - a.at || b.id - a.id);
}

const COLUMNS: { key: SortKey; label: () => string; right?: boolean }[] = [
  { key: "title", label: m.library_colTitle },
  { key: "why", label: m.trash_colWhat },
  { key: "at", label: m.trash_colSince },
  { key: "size", label: m.trash_colSize, right: true },
];

const PAGE = 200;

export function LibraryTrash() {
  const qc = useQueryClient();
  const locale = localeOf();
  const localize = useLocalize();
  const headingId = useId();
  const keepId = useId();
  const [ask, dialog] = useConfirm();
  // The newest at once; the whole trash, which may take a while, follows
  const first = useQuery({ queryKey: ["backups", "first"], queryFn: () => getTrash({ data: { first: true } }) });
  const whole = useQuery({
    queryKey: ["backups", "whole"],
    queryFn: () => getTrash({ data: { first: false } }),
    enabled: Boolean(first.data?.more),
  });
  const data = first.data?.more ? (whole.data ?? first.data) : first.data;
  const error = first.error ?? whole.error;
  /** Sizes, questions and "Empty" need all of it. */
  const loading = Boolean(data?.more);
  const [sort, setSort] = useState<{ key: SortKey; up: boolean }>({ key: "at", up: false });
  const rows = useMemo(() => sortEntries(data?.entries ?? [], sort.key, sort.up, locale), [data, sort, locale]);
  // Rows are drawn as they are scrolled to: ten thousand at once take seconds
  const [drawn, setDrawn] = useState(PAGE);
  const end = useRef<HTMLDivElement>(null);
  const rest = rows.length > drawn;
  // biome-ignore lint/correctness/useExhaustiveDependencies: observed anew after each page, which tells again
  useEffect(() => {
    if (!rest || !end.current) return;
    const seen = new IntersectionObserver(
      (found) => {
        if (found.some((f) => f.isIntersecting)) setDrawn((n) => n + PAGE);
      },
      { rootMargin: "1000px" },
    );
    seen.observe(end.current);
    return () => seen.disconnect();
  }, [rest, drawn]);
  // "Sort out" says how long the files are kept
  const refresh = () => Promise.all(["backups", "sortout", "library", "history"].map((key) => qc.invalidateQueries({ queryKey: [key] })));
  const remove = useMutation({
    mutationFn: (operationIds: number[]) => deleteBackupsFn({ data: { operationIds } }),
    onSettled: refresh,
  });
  const restore = useMutation({
    mutationFn: (operationIds: number[]) => restoreTrashFn({ data: { operationIds } }),
    onSettled: refresh,
  });
  const keep = useMutation({
    mutationFn: (days: (typeof BACKUP_DAYS)[number] | null) => keepBackups({ data: { days } }),
    onSuccess: refresh,
  });
  // The button that was used is gone or was disabled: the focus goes to what came of it
  const told = useRef<HTMLDivElement>(null);
  const outcome = remove.data ?? restore.data ?? remove.error ?? restore.error;
  useEffect(() => {
    if (outcome) told.current?.focus();
  }, [outcome]);
  if (!data) return <ErrorNote error={error} />;

  const { entries } = data;
  const busy = remove.isPending || restore.isPending;
  // Only what came of the last click is told
  // Exactly the files the question counted: what turned up or became free since stays
  const deleteFiles = (operationIds: number[]) => {
    restore.reset();
    remove.mutate(operationIds);
  };
  const bringBack = (operationIds: number[]) => {
    remove.reset();
    restore.mutate(operationIds);
  };
  const size = entries.reduce((n, e) => n + e.size, 0);
  const emptiable = entries.filter((e) => deletableOf(e).length > 0);
  const staying = entries.filter((e) => protectedOf(e) > 0).length;
  const olderNote = (days: number) => {
    const n = data.older.find((o) => o.days === days)?.n;
    return n ? `${m.backups_confirmOlder({ n })} ` : "";
  };
  const confirmed = async (title: string, body: string) => (await ask({ title, body, confirm: m.trash_forGood() })) !== null;
  const empty = async () => {
    const files = emptiable.flatMap(deletableOf);
    const body = [
      m.trash_emptyBody({ n: emptiable.length, size: formatBytes(sizeOf(files), locale) }),
      m.backups_confirmBody(),
      staying ? m.trash_emptyStays({ n: staying }) : "",
    ];
    if (await confirmed(m.trash_emptyAsk(), body.filter(Boolean).join(" "))) deleteFiles(files.map((f) => f.operationId));
  };
  const oneForGood = async (e: Entry) => {
    const files = deletableOf(e);
    const body = [m.trash_frees({ size: formatBytes(sizeOf(files), locale) }), m.backups_confirmBody()];
    if (await confirmed(m.trash_deleteAsk({ title: titleOf(e) }), body.join(" "))) {
      deleteFiles(files.map((f) => f.operationId));
    }
  };

  return (
    <Panel aria-labelledby={headingId} className="flex flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 sm:px-5">
        <div className="flex min-w-0 flex-grow basis-72 flex-col gap-0.5">
          <h2 id={headingId} aria-live="polite" className="m-0 text-lg font-semibold">
            {loading
              ? m.trash_loading()
              : entries.length
                ? m.trash_heading({ n: entries.length, size: formatBytes(size, locale) })
                : m.trash_empty()}
          </h2>
          <span className="text-[13px] text-muted">{m.trash_text()}</span>
          {data.days !== null && entries.some((e) => e.why === "duplicate" || e.why === "subtitle") && (
            <span className="text-[13px] text-muted">{m.trash_notByItself()}</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
          <label htmlFor={keepId}>{m.trash_keep()}</label>
          <Select
            id={keepId}
            value={data.days ?? ""}
            // Its question counts what goes at once: of the whole trash
            disabled={keep.isPending || loading}
            onChange={async (e) => {
              const days = BACKUP_DAYS.find((d) => String(d) === e.target.value) ?? null;
              if (days === null || (await confirmed(m.backups_confirmKeep({ days }), `${olderNote(days)}${m.backups_confirmBody()}`)))
                keep.mutate(days);
            }}
          >
            <option value="">{m.trash_never()}</option>
            {BACKUP_DAYS.map((days) => (
              <option key={days} value={days}>
                {days === 365 ? m.trash_afterYear() : m.trash_after({ days })}
              </option>
            ))}
          </Select>
        </div>
        {!loading && emptiable.length > 0 && (
          <Button disabled={busy} className="border-danger/50 text-danger hover:text-danger" onClick={empty}>
            {m.trash_emptyNow()}
          </Button>
        )}
      </div>
      <div ref={told} tabIndex={-1}>
        <ErrorNote error={remove.error ?? restore.error ?? keep.error} />
        {remove.data && (
          <StatusNote tone={remove.data.kept ? "muted" : "ok"}>
            {m.backups_deleted({ n: remove.data.deleted, size: formatBytes(remove.data.bytes, locale) })}
            {remove.data.kept > 0 && ` ${m.backups_kept({ n: remove.data.kept })}`}
            {remove.data.stayed?.slice(0, 5).map((f) => (
              <span key={f.name} className="block break-all">
                {splitPath(f.name).file}: {STAYS[f.why]()}
              </span>
            ))}
          </StatusNote>
        )}
        {restore.data && (
          <StatusNote tone={restore.data.failed.length ? "muted" : "ok"}>
            {m.trash_restored({ n: num(restore.data.undone, locale), total: num(restore.data.total, locale) })}
            {[...new Set(restore.data.failed)].slice(0, 5).map((reason) => (
              <span key={reason} className="block">
                {localize(reason)}
              </span>
            ))}
          </StatusNote>
        )}
      </div>
      {rows.length > 0 && (
        <table role="table" aria-label={m.library_tabTrash()} className="w-full table-fixed border-collapse text-left text-sm max-md:block">
          <thead role="rowgroup" className="max-md:block">
            <tr role="row" className="border-y border-line-2 max-md:flex max-md:flex-wrap">
              {COLUMNS.map((c) => {
                const on = sort.key === c.key;
                return (
                  <th
                    key={c.key}
                    role="columnheader"
                    scope="col"
                    aria-sort={on ? (sort.up ? "ascending" : "descending") : "none"}
                    className={cx("p-0 font-medium", c.key === "at" && "md:w-28", c.key === "size" && "md:w-28")}
                  >
                    <button
                      type="button"
                      onClick={() => setSort({ key: c.key, up: on ? !sort.up : c.key === "title" || c.key === "why" })}
                      className={cx(
                        "min-h-11 w-full cursor-pointer border-0 bg-transparent px-3 text-[13px] font-medium",
                        c.right ? "md:text-right" : "text-left",
                        on ? "bg-panel-2 text-strong" : "text-muted",
                      )}
                    >
                      {c.label()} <span aria-hidden="true">{on ? (sort.up ? "▲" : "▼") : ""}</span>
                    </button>
                  </th>
                );
              })}
              <th role="columnheader" scope="col" className="max-md:hidden md:w-64">
                <span className="sr-only">{m.trash_colActions()}</span>
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup" className="max-md:block">
            {rows.slice(0, drawn).map((e) => (
              <Row
                key={e.id}
                entry={e}
                locale={locale}
                // An entry may be cut off where the first part ends
                busy={busy || loading}
                onRestore={() => bringBack(e.files.map((f) => f.operationId))}
                onDelete={() => oneForGood(e)}
              />
            ))}
          </tbody>
        </table>
      )}
      {rest && <div ref={end} className="h-px" />}
      {dialog}
    </Panel>
  );
}

const CELL = "px-3 py-2.5 align-middle max-md:block max-md:py-1";

function Row({
  entry: e,
  locale,
  busy,
  onRestore,
  onDelete,
}: {
  entry: Entry;
  locale: string;
  busy: boolean;
  onRestore: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const title = titleOf(e);
  const more = moreOf(e, locale);
  return (
    <tr role="row" className="border-b border-row last:border-b-0 max-md:block max-md:py-2">
      <td role="cell" className={CELL}>
        <div className="flex min-w-0 items-start gap-3">
          {e.poster ? (
            <img src={e.poster} alt="" loading="lazy" className="h-[54px] w-9 flex-shrink-0 rounded object-cover" />
          ) : (
            <span
              aria-hidden="true"
              style={tileStyle(e.title)}
              className="poster-tile flex h-[54px] w-9 flex-shrink-0 items-center justify-center rounded text-[13px] font-semibold"
            >
              {e.title.slice(0, 2).toUpperCase()}
            </span>
          )}
          <div className="flex min-w-0 flex-grow flex-col">
            <span className="font-medium break-words text-strong">{title}</span>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={open ? listId : undefined}
              onClick={() => setOpen(!open)}
              className="min-h-6 cursor-pointer self-start border-0 bg-transparent p-0 text-left text-[13px] text-muted hover:text-strong pointer-coarse:min-h-11"
            >
              {contentOf(e)} <span aria-hidden="true">{open ? "▴" : "▾"}</span>
              <span className="sr-only">, {m.trash_showFiles()}</span>
            </button>
            {open && (
              <ul id={listId} className="m-0 flex list-none flex-col gap-1 p-0 pt-1 font-mono text-xs">
                {e.files.map((f) => {
                  const { dir, file } = splitPath(f.name);
                  return (
                    <li key={f.operationId} className="flex min-w-0 flex-col">
                      <PathName path={f.name} dir={dir} file={file} dirClassName="text-dim" fileClassName="text-ink" />
                      <span className="break-all text-muted">
                        {formatBytes(f.size, locale)} · {m.trash_liesAt({ path: f.path })}
                        {f.protected && ` · ${m.trash_stays()}`}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </td>
      <td role="cell" className={CELL}>
        <span className="block">{whyOf(e)}</span>
        {more.text && <span className={cx("block text-[13px]", more.warn ? "text-accent" : "text-muted")}>{more.text}</span>}
        {/* A last copy has no delete button: where it lies, so that it can be found */}
        {e.files
          .filter((f) => f.protected)
          .slice(0, 5)
          .map((f) => (
            <span key={f.operationId} className="block font-mono text-xs break-all text-muted">
              {f.path}
            </span>
          ))}
      </td>
      <td role="cell" className={cx(CELL, "text-[13px] text-muted")}>
        {sinceText(e.at, locale)}
      </td>
      <td role="cell" className={cx(CELL, "whitespace-nowrap text-muted md:text-right")}>
        {formatBytes(e.size, locale)}
      </td>
      <td role="cell" className={cx(CELL, "md:text-right")}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 md:justify-end">
          <Button disabled={busy} aria-label={m.trash_restoreOf({ title })} onClick={onRestore}>
            {m.trash_restore()}
          </Button>
          {deletableOf(e).length > 0 && (
            <button
              type="button"
              disabled={busy}
              aria-label={m.trash_deleteOf({ title })}
              onClick={onDelete}
              className="min-h-9 cursor-pointer border-0 bg-transparent p-0 text-[13px] font-medium text-danger hover:underline disabled:opacity-50 pointer-coarse:min-h-11"
            >
              {m.trash_forGood()}
            </button>
          )}
        </div>
      </td>
    </tr>
  );
}
