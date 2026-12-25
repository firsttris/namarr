import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type Action,
  exists,
  type FileMeta,
  loadIds,
  type MatchResult,
  mapLimit,
  orderMoves,
  type Parsed,
  type PreviewConfig,
  type PreviewInput,
  type PreviewItem,
  type Rule,
  readMetadata,
  resolveInRoots,
  type ScannedFile,
  TARGET_EXISTS,
  usesIds,
} from "@namarr/core";

import { getItem, getSettings, type JobConfig, type JobItem, updateItem } from "@namarr/db";
import { FS_CONCURRENCY, type JobServiceDeps, Leaving, movesOf, type StoredMatch } from "./job-common.server.ts";

// The parts of a preview: what goes in, and what stands in its way.

export async function toInput(item: JobItem): Promise<PreviewInput> {
  let mtime = new Date(0);
  let birthtime = new Date(0);
  try {
    const st = await fs.stat(item.sourcePath);
    mtime = st.mtime;
    birthtime = st.birthtime;
  } catch {
    // file vanished; the item fails on execution
  }
  const file: ScannedFile = {
    path: item.sourcePath,
    relative: path.basename(item.sourcePath),
    size: item.size,
    mtime,
    birthtime,
    inode: 0,
    companions: item.companions.map((c) => ({ path: c.from, suffix: c.suffix ?? "" })),
  };
  return {
    file,
    parsed: item.parsedJson as Parsed,
    match: (item.matchJson as StoredMatch | null) ?? undefined,
    targetOverride: item.overrideTarget ?? undefined,
    excluded: item.excluded,
    approved: item.approved,
  };
}

/** Library folders must lie inside the allowed folders too, like every other target. */
export async function resolveTargetFolders(targets: JobConfig["targets"], roots: string[]): Promise<JobConfig["targets"]> {
  if (!targets) return undefined;
  const resolve = async (p?: string) => (p ? resolveInRoots(p, roots) : undefined);
  return { movie: await resolve(targets.movie), series: await resolve(targets.series), music: await resolve(targets.music) };
}

export function previewConfig(config: JobConfig): PreviewConfig {
  return {
    mode: config.mode,
    preset: config.preset,
    template: config.template,
    rules: (config.rules ?? []) as Rule[],
    targetRoot: config.targetRoot,
    targets: config.targets,
    autoThreshold: config.autoThreshold,
  };
}

/** `{imdb}` and `{tvdb}` in the template: the matches need the IDs from the details of their title. */
export async function loadIdsFor(deps: JobServiceDeps, config: JobConfig, items: JobItem[], inputs: PreviewInput[]) {
  if (![config.template?.movie, config.template?.episode].some((t) => t && usesIds(t))) return;
  const matches = inputs.map((i) => i.match).filter((m): m is MatchResult => Boolean(m?.best && !m.best.ids));
  if (!matches.length) return;
  const settings = getSettings(deps.db);
  const provider = deps.provider(settings, { series: config.provider, media: config.media });
  if (!provider) return;
  const before = new Map(items.map((i) => [i.id, JSON.stringify(i.matchJson)]));
  const changed = new Set(await loadIds(matches, provider, { language: config.language ?? settings.language }));
  deps.db.transaction(() => {
    inputs.forEach((input, i) => {
      const { id } = items[i]!;
      // Another match chosen meanwhile stays
      if (input.match && changed.has(input.match) && JSON.stringify(getItem(deps.db, id)?.matchJson) === before.get(id))
        updateItem(deps.db, id, { matchJson: input.match });
    });
  });
}

/**
 * EXIF dates and audio tags for metadata rules. The workbench recomputes the preview on every
 * rule change, so results are cached per file version (path, size, mtime). Eight at a time.
 */
export async function loadMetadata(deps: JobServiceDeps, cache: Map<string, FileMeta>, inputs: PreviewInput[]) {
  const key = (f: ScannedFile) => `${f.path}|${f.size}|${f.mtime.getTime()}`;
  const todo = inputs.filter((i) => !cache.has(key(i.file)));
  for (let i = 0; i < todo.length; i += 8) {
    const metas = await Promise.all(todo.slice(i, i + 8).map((t) => readMetadata(t.file.path, deps.probe)));
    for (const [k, m] of metas.entries()) cache.set(key(todo[i + k]!.file), m);
  }
  for (const input of inputs) input.meta = cache.get(key(input.file));
  // Keep the cache bounded: drop the oldest entries.
  for (const k of cache.keys()) {
    if (cache.size <= 20_000) break;
    cache.delete(k);
  }
}

/** An existing target is a conflict unless the policy resolves it. */
export async function markExisting(items: PreviewItem[], action: Action) {
  const there = new Set<PreviewItem>();
  await mapLimit(items, FS_CONCURRENCY, async (item) => {
    if (item.target && item.target !== item.source && (await exists(item.target))) there.add(item);
  });
  // In the order of the run: a name that another file of the job really gives up is free by then
  const free = new Leaving();
  for (const item of orderMoves(items, movesOf)) {
    if (!item.conflict && there.has(item) && !(await free.has(item.target!))) {
      item.conflict = "exists";
      item.reasons = [...item.reasons, TARGET_EXISTS];
    }
    if (action !== "copy" && item.state === "ready" && !item.conflict)
      for (const { from, to } of movesOf(item)) if (from !== to) free.add(from);
  }
}
