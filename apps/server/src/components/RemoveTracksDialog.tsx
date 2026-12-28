import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { Button, ErrorNote } from "~/components/ui";
import { previewTracks, removeTracksFn } from "~/functions/tracks.functions";
import { localeOf, useLocalize } from "~/lib/i18n";
import { languageName } from "~/lib/library-health";
import {
  chunks,
  freed,
  freedByAll,
  type Group,
  groupPreviews,
  keptAudio,
  type Preview,
  type ScanPreview,
  sharedTracks,
} from "~/lib/remove-tracks";
import { audioText, trackNotes } from "~/lib/tracks";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

type Track = ScanPreview["tracks"][number];

const SUBTITLE_FORMATS: Record<string, string> = { subrip: "SRT", ass: "ASS", hdmv_pgs_subtitle: "PGS", dvd_subtitle: "VobSub" };

/** One line per track, as the page names them: language, format, what sets it apart. */
function trackText(track: Track, locale: string): string {
  const language = track.language ? languageName(track.language, locale) : m.remove_unknownLanguage();
  const format =
    track.type === "audio"
      ? audioText({ ...track, codec: track.codec ?? "unknown" }, locale)
      : (SUBTITLE_FORMATS[track.codec ?? ""] ?? track.codec?.toUpperCase());
  return [
    language,
    format,
    track.default && m.remove_default(),
    track.forced && m.remove_forced(),
    ...trackNotes({ ...track, codec: track.codec ?? "unknown" }),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What a choice saves: said as exactly as the files allow. */
function savingText(found: { bytes: number; unknown: boolean; none?: boolean }, locale: string): string {
  if (found.none) return m.remove_savesNothing();
  if (!found.unknown) return m.remove_saves({ size: formatBytes(found.bytes, locale) });
  return found.bytes ? m.remove_savesAtLeast({ size: formatBytes(found.bytes, locale) }) : m.remove_savesUnknown();
}

/** Files read with one call, so that a long series says how far it is. */
const PREVIEW_BATCH = 10;
/** The most one start takes. */
const START_BATCH = 500;

export function RemoveTracksDialog({
  fileIds,
  name,
  backupDays,
  hasKeep,
  onClose,
}: {
  fileIds: number[];
  name: string;
  backupDays: number | null;
  /** Languages to keep are set: otherwise nothing comes ticked, and the dialog says how it would. */
  hasKeep: boolean;
  onClose: () => void;
}) {
  const locale = localeOf();
  const localize = useLocalize();
  const qc = useQueryClient();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    opener.current = document.activeElement;
    dialog.current?.showModal();
    return () => {
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
  }, []);

  // Reads every file: asked once per opening
  const [read, setRead] = useState(0);
  const preview = useQuery({
    queryKey: ["trackPreview", ...fileIds],
    queryFn: async ({ signal }) => {
      const found: Preview[] = [];
      for (const part of chunks(fileIds, PREVIEW_BATCH)) {
        // Closed meanwhile: the rest is not read
        if (signal.aborted) break;
        found.push(...(await previewTracks({ data: { fileIds: part } })));
        setRead(found.length);
      }
      return found;
    },
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
  const { groups, refused } = groupPreviews(preview.data ?? []);
  const [chosen, setChosen] = useState<Record<string, number[]>>({});
  const removeOf = (g: Group) => chosen[g.key] ?? g.files[0]!.suggested;

  const going = groups.filter((g) => removeOf(g).length);
  const files = going.flatMap((g) => g.files.map((file) => ({ file, remove: removeOf(g) })));
  const count = files.reduce((n, f) => n + f.remove.length, 0);
  const saved = going.reduce(
    (sum, g) => {
      const one = freedByAll(g.files, removeOf(g));
      return { bytes: sum.bytes + one.bytes, unknown: sum.unknown || one.unknown, none: sum.none && one.none };
    },
    { bytes: 0, unknown: false, none: true },
  );
  // Room for the new versions, whether they free anything afterwards or not
  const rest = files.reduce((n, f) => n + f.file.size - freed(f.file, f.remove).bytes, 0);
  const hardlinked = files.filter((f) => f.file.hardlinked).length;

  const start = useMutation({
    mutationFn: async () => {
      const all = files.map((f) => ({ fileId: f.file.fileId, remove: f.remove, seen: f.file.seen }));
      for (const part of chunks(all, START_BATCH)) await removeTracksFn({ data: { files: part } });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["tracks"] });
      dialog.current?.close();
    },
  });

  return (
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-h`}
      onClose={onClose}
      className="m-auto max-h-[calc(100dvh-32px)] w-[min(720px,calc(100vw-24px))] overflow-hidden rounded-[14px] border border-btn-line bg-panel p-0 text-ink open:flex open:flex-col"
    >
      <h2 id={`${id}-h`} className="m-0 border-b border-row px-5 py-4 text-lg font-semibold [overflow-wrap:anywhere]">
        {m.remove_title({ name })}
      </h2>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
        {preview.isPending && (
          <p role="status" className="m-0 text-sm text-muted">
            {fileIds.length > PREVIEW_BATCH ? m.remove_loadingOf({ n: read, total: fileIds.length }) : m.remove_loading()}
          </p>
        )}
        <ErrorNote error={preview.error} onRetry={() => void preview.refetch()} />
        {!hasKeep && groups.length > 0 && (
          <p className="m-0 text-[13px] text-muted">
            {m.remove_noKeep()}{" "}
            <Link to="/settings" search={{ tab: "tracks" }}>
              {m.remove_setLanguages()}
            </Link>
          </p>
        )}
        {groups.length > 0 && <p className="m-0 text-[13px] text-soft">{m.remove_ticked()}</p>}
        {groups.map((g) => (
          <TrackGroup key={g.key} group={g} remove={removeOf(g)} onChange={(remove) => setChosen((c) => ({ ...c, [g.key]: remove }))} />
        ))}
        {refused.length > 0 && (
          <section className="flex flex-col gap-1.5">
            <h3 className="m-0 text-sm font-semibold">{m.remove_impossible()}</h3>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[13px]">
              {refused.map((r) => (
                <li key={r.fileId} className="flex flex-col">
                  <span className="font-mono text-xs [overflow-wrap:anywhere]">{r.file}</span>
                  <span className="text-muted">{localize(r.refused)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {count > 0 && (
          <ul className="m-0 flex list-none flex-col gap-1 border-t border-row px-0 pt-3 pb-0 text-[13px] text-muted">
            <li>{backupDays ? m.remove_backupDays({ days: backupDays }) : m.remove_backupKept()}</li>
            <li>{m.remove_extra({ size: formatBytes(rest, locale) })}</li>
            {hardlinked > 0 && <li className="text-accent">{m.remove_hardlinked({ n: hardlinked })}</li>}
          </ul>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-row px-5 py-3.5">
        <span role="status" className="min-w-0 flex-grow text-[13px] text-muted">
          {preview.data && (count ? savingText(saved, locale) : m.remove_nothing())}
        </span>
        <ErrorNote error={start.error} />
        <Button onClick={() => dialog.current?.close()}>{m.common_cancel()}</Button>
        <Button variant="accent" disabled={!count || start.isPending} onClick={() => start.mutate()}>
          {count ? m.remove_start({ n: count }) : m.remove_action()}
        </Button>
      </div>
    </dialog>
  );
}

function TrackGroup({ group, remove, onChange }: { group: Group; remove: number[]; onChange: (remove: number[]) => void }) {
  const locale = localeOf();
  const first = group.files[0]!;
  const many = group.files.length > 1;
  const shared = sharedTracks(group.files);
  const lastId = useId();
  const audioLeft = keptAudio(first.tracks, remove);
  return (
    <section className="flex flex-col gap-2 rounded-[10px] border border-line-2 bg-panel-2 px-3.5 py-3">
      <h3 className="m-0 flex flex-wrap items-baseline justify-between gap-x-3 text-sm font-semibold">
        <span className="min-w-0 [overflow-wrap:anywhere]">{many ? m.library_fileCount({ n: group.files.length }) : first.file}</span>
        {remove.length > 0 && <span className="font-mono text-xs font-normal">{savingText(freedByAll(group.files, remove), locale)}</span>}
      </h3>
      {(["audio", "subtitle"] as const).map((type) => {
        const tracks = shared.filter((t) => t.type === type);
        if (!tracks.length) return null;
        return (
          <fieldset key={type} className="m-0 min-w-0 border-0 p-0">
            <legend className="mb-0.5 p-0 text-xs font-medium text-muted">
              {type === "audio" ? m.library_tracksAudio() : m.library_tracksSubs()}
            </legend>
            {tracks.map((t) => {
              const ticked = remove.includes(t.index);
              const last = type === "audio" && !ticked && audioLeft === 1;
              return (
                <label key={t.index} className="flex min-h-7 items-start gap-2 py-0.5 text-[13px] pointer-coarse:min-h-11">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={ticked}
                    disabled={last}
                    aria-describedby={last ? lastId : undefined}
                    onChange={(e) => onChange(e.target.checked ? [...remove, t.index] : remove.filter((i) => i !== t.index))}
                  />
                  <span className={ticked ? "text-muted line-through" : "text-soft"}>{trackText(t, locale)}</span>
                </label>
              );
            })}
          </fieldset>
        );
      })}
      {first.noKept && <p className="m-0 text-xs text-muted">{m.remove_noneKept()}</p>}
      {audioLeft === 1 && first.tracks.filter((t) => t.type === "audio").length > 0 && (
        <p id={lastId} className="m-0 text-xs text-muted">
          {m.remove_lastAudio()}
        </p>
      )}
      {many && (
        <details className="text-xs text-muted">
          <summary className="w-fit cursor-pointer py-1 pointer-coarse:py-3">{m.remove_which()}</summary>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {group.files.map((f) => (
              <li key={f.fileId} className="flex flex-wrap justify-between gap-x-3">
                <span className="min-w-0 font-mono [overflow-wrap:anywhere]">{f.file}</span>
                {remove.length > 0 && <span>{savingText({ ...freed(f, remove), none: f.hardlinked }, locale)}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
