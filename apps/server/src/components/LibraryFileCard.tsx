import { MEDIA_VERSION } from "@namarr/core/types";
import type { ReactNode } from "react";
import { type CheckActions, FileCheckNote } from "~/components/FileCheck";
import { FileCondition, wantedAudio } from "~/components/FileCondition";
import { type PlayTarget, ProbeTrackSummary } from "~/components/LibraryTitleModals";
import { Button } from "~/components/ui";
import type { getTitleDetailFn } from "~/functions/collection.functions";
import { bestFirst, isSpare } from "~/lib/library-copies";
import type { Filtered } from "~/lib/library-health";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

export type TitleFile = NonNullable<Awaited<ReturnType<typeof getTitleDetailFn>>["detail"]>["files"][number];

/** What the page of a title knows and does for each of its files. */
export type FileActions = {
  /** The folder of the title: paths are shown from there on. */
  root: string;
  /** All files of the title: a double episode can go when others have both. */
  all: TitleFile[];
  language: string;
  filtered: Filtered;
  tooShort: Record<number, number>;
  long?: number[];
  probes: Record<number, Parameters<typeof ProbeTrackSummary>[0]["state"]>;
  toggleProbe: (id: number) => void;
  play: (target: PlayTarget) => void;
  external: (target: PlayTarget) => void;
  archive: (id: number, path: string) => void;
  archiving: boolean;
  /** Unset where no subtitles can be looked for. */
  subtitles?: { queued: Set<number>; fetch: (jobItemId: number) => void; pending: boolean };
  sidecars: (id: number) => ReactNode;
  /** Unset where the title has the button for all files. */
  checkSubtitles?: (id: number, name: string) => ReactNode;
  check?: CheckActions;
  /** Unset without ffprobe. */
  removeTracks?: (id: number, name: string) => void;
  /** Make it smaller. `label`: what it is, as the page names it. */
  sample?: (id: number, label: string) => void;
  /** What is being made of the file, or became of it. `instead`: it stands in place of the buttons. */
  conversion?: (file: TitleFile, name: string) => { box: ReactNode; instead: boolean } | undefined;
};

const within = (root: string, file: string) => (file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file);

/** The files of one movie or episode, the best first. `children`: more buttons for each. */
export function LibraryFiles(props: { files: TitleFile[]; label: string; actions: FileActions; children?: ReactNode }) {
  const { actions } = props;
  const { files, isBest } = bestFirst(props.files, wantedAudio(actions.language, actions.filtered), actions.tooShort, actions.long);
  const sameName = (f: TitleFile) => files.filter((o) => o !== f && f.wrongTarget && (o.wrongTarget ?? o.path) === f.wrongTarget);
  return (
    <ul className="m-0 flex list-none flex-col gap-3 divide-y divide-row p-0">
      {files.map((f) => (
        <li key={f.id} className="not-last:pb-3">
          <LibraryFileCard
            file={f}
            label={props.label}
            spare={isSpare(f, actions.all, actions.long)}
            best={isBest(f)}
            blocked={
              sameName(f).length
                ? [f, ...sameName(f)].some((o) => isSpare(o, actions.all, actions.long))
                  ? m.library_sameName()
                  : m.library_sameNameFormat()
                : undefined
            }
            actions={actions}
          >
            {props.children}
          </LibraryFileCard>
        </li>
      ))}
    </ul>
  );
}

/** One file with everything there is to know and do about it. `spare`: there is another one, so this one can go. */
function LibraryFileCard(props: {
  file: TitleFile;
  label: string;
  spare: boolean;
  best: boolean;
  /** Why it cannot take its new name yet. */
  blocked?: string;
  actions: FileActions;
  children?: ReactNode;
}) {
  const { file, label, spare, actions } = props;
  const name = file.path.slice(file.path.lastIndexOf("/") + 1);
  const { subtitles } = actions;
  const item = file.jobItemId;
  const queued = Boolean(item && subtitles?.queued.has(item));
  const resolution = file.media?.resolution ?? file.quality;
  // With everything read, the card says all that reading it again would
  const complete = file.media?.version === MEDIA_VERSION;
  const probe = complete ? undefined : actions.probes[file.id];
  const conversion = actions.conversion?.(file, name);
  return (
    <div data-file={file.id} tabIndex={-1} className="flex flex-col gap-2 text-xs">
      <div className="flex flex-col gap-0.5">
        <span className="break-all font-mono text-ink" title={file.path}>
          {within(actions.root, file.path)}
        </span>
        {file.wrongTarget && (
          <span className="break-all text-muted">
            {m.library_newName()}: <span className="font-mono text-accent">{within(actions.root, file.wrongTarget)}</span>
          </span>
        )}
        {props.blocked && <span className="text-danger">{props.blocked}</span>}
      </div>
      <span className="font-mono text-muted">
        {props.best && (
          <span className="mr-2 rounded bg-panel-2 px-1.5 py-0.5 font-medium font-sans text-ok">{m.library_bestVersion()}</span>
        )}
        {[resolution, file.media?.videoCodec, formatBytes(file.size)].filter(Boolean).join(" · ")}
      </span>
      {actions.check && <FileCheckNote file={file} actions={actions.check} />}
      <FileCondition file={file} expected={actions.tooShort[file.id]} language={actions.language} filtered={actions.filtered} />
      {actions.sidecars(file.id)}
      {conversion?.box}
      <div className={conversion?.instead ? "hidden" : "flex flex-wrap items-center gap-2"}>
        {props.children}
        <Button
          size="sm"
          aria-label={`${m.library_play()}: ${name}`}
          onClick={() => actions.play({ id: file.id, label, path: file.path, quality: file.quality, size: file.size })}
        >
          ▶ {m.library_play()}
        </Button>
        <Button
          size="sm"
          aria-label={`${m.player_short()}: ${name}`}
          onClick={() => actions.external({ id: file.id, label, path: file.path, quality: file.quality, size: file.size })}
        >
          {m.player_short()}
        </Button>
        {!complete && (
          <Button
            size="sm"
            aria-label={`${m.library_tracks()}: ${name}`}
            aria-expanded={Boolean(probe)}
            onClick={() => actions.toggleProbe(file.id)}
          >
            {m.library_tracks()}
          </Button>
        )}
        {actions.removeTracks && /\.mkv$/i.test(name) && (
          <Button size="sm" aria-label={`${m.remove_action()}: ${name}`} onClick={() => actions.removeTracks?.(file.id, name)}>
            {m.remove_action()}
          </Button>
        )}
        {actions.sample && (
          <Button size="sm" variant="marked" aria-label={`${m.sample_open()}: ${name}`} onClick={() => actions.sample?.(file.id, label)}>
            {m.sample_open()}
          </Button>
        )}
        {actions.checkSubtitles?.(file.id, name)}
        {subtitles && item && (
          <Button size="sm" disabled={queued || subtitles.pending} onClick={() => subtitles.fetch(item)}>
            {queued ? m.library_subtitleQueued() : m.library_subtitleFetch()}
          </Button>
        )}
        {spare && (
          <Button
            size="sm"
            aria-label={`${m.library_archiveDuplicate()}: ${name}`}
            disabled={actions.archiving}
            onClick={() => actions.archive(file.id, file.path)}
          >
            {m.library_archiveDuplicate()}
          </Button>
        )}
      </div>
      {probe && <ProbeTrackSummary state={probe} />}
    </div>
  );
}
