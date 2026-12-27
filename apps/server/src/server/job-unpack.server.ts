import * as path from "node:path";
import {
  asFolder,
  isUnpacked,
  isVolume,
  msg,
  type Parsed,
  packedIn,
  parsePacked,
  parseTrack,
  type ScannedFile,
  scanPacked,
} from "@namarr/core";
import { dropArchiveNotes, getJob, inNewerJob, type Job, type JobItem, knownFiles, updateJob } from "@namarr/db";
import type { JobServiceDeps } from "./job-common.server.ts";

// The archives of a job. For the preview they are only listed: a video in one becomes a file of the job, with
// the path `…/x.rar!//video.mkv`, and is unpacked when the job runs.

export const EMPTY_ARCHIVE = msg("unpack_error_empty");

export type ArchiveNote = Pick<JobItem, "sourcePath" | "size" | "reasons"> &
  Partial<Pick<JobItem, "companions">> & { state: "needs_review" | "skipped" };

function noteSignatures({ db, bus }: JobServiceDeps, { id, kind }: Job, signatures: Record<string, string>) {
  const { config } = getJob(db, id)!;
  updateJob(db, id, { config: { ...config, archives: { ...config.archives, ...signatures } } });
  if (kind === "manual") return;
  const itemIds = Object.keys(signatures).flatMap((archive) => dropArchiveNotes(db, archive));
  if (itemIds.length) bus.emit({ type: "item.updated", jobId: id, itemIds });
}

export async function packedFiles(
  deps: JobServiceDeps,
  job: Job,
  root: string,
  signal: AbortSignal,
): Promise<{ files: { file: ScannedFile; parsed: Parsed }[]; notes: ArchiveNote[] }> {
  const { media, recursive, files: only, resumed, retried } = job.config;
  const music = media === "music";
  const unpacker = deps.unpacker ?? {
    list: () => Promise.reject(Object.assign(new Error(msg("unpack_error_noTool")), { name: "UnpackError" })),
  };
  const found = await scanPacked(root, unpacker, { media, recursive, signal, only: (set) => only?.includes(set.first) ?? true });
  noteSignatures(deps, job, found.signatures);
  const notes: ArchiveNote[] = found.problems.map((p) => ({ sourcePath: p.archive, size: 0, state: "needs_review", reasons: [p.error] }));
  for (const archive of found.empty) notes.push({ sourcePath: archive, size: 0, state: "needs_review", reasons: [EMPTY_ARCHIVE] });

  const files: { file: ScannedFile; parsed: Parsed }[] = [];
  const present = [...found.present];
  const known = new Map<string, ReturnType<typeof knownFiles>>();
  const knownIn = (dir: string) => {
    if (!known.has(dir))
      known.set(
        dir,
        knownFiles(deps.db, dir).filter((f) => !packedIn(f.path)),
      );
    return known.get(dir)!;
  };
  for (const file of found.files) {
    // The client unpacked it, and a job has moved that file away since. By name alone it could be any other file
    if (job.kind !== "manual" && knownIn(path.dirname(file.archive)).some((f) => f.size === file.size && isUnpacked(f, file))) {
      present.push(file);
      continue;
    }
    if ((resumed || retried) && inNewerJob(deps.db, { jobId: job.id, sourcePath: file.path })) continue;
    // As for loose files: the folder's own name is context too
    const dir = path.dirname(file.archive);
    const isRoot = path.dirname(root) === dir && isVolume(root);
    const folders = isRoot ? path.basename(dir) : path.join(path.basename(root), path.relative(root, dir));
    files.push({ file, parsed: music ? parseTrack(asFolder(file)) : parsePacked(folders, file) });
  }
  // In the workbench the video next to the archive is in the list itself
  if (job.kind !== "manual")
    for (const { path: sourcePath, size, companions } of present)
      notes.push({
        sourcePath,
        size,
        companions: companions.map((c) => ({ from: c.path, to: "", suffix: c.suffix })),
        state: "skipped",
        reasons: [msg("unpack_reason_present")],
      });
  return { files, notes };
}
