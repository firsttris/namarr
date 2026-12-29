import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type Action,
  APPROVED,
  circleBreakers,
  exists,
  type FileMeta,
  loadDetails,
  type MatchResult,
  mapLimit,
  missingDetails,
  onDisk,
  orderMoves,
  type Parsed,
  type PreviewConfig,
  type PreviewInput,
  type PreviewItem,
  parse,
  pathKey,
  type Rule,
  readMetadata,
  realpathOrName,
  resolveInRoots,
  type ScannedFile,
  TARGET_EXISTS,
  templateFor,
} from "@namarr/core";

import {
  type Db,
  findDoneItemByTarget,
  findItemByOperation,
  getItem,
  getSettings,
  type JobConfig,
  type JobItem,
  type SeriesProvider,
  updateItem,
} from "@namarr/db";
import { FS_CONCURRENCY, type JobServiceDeps, Leaving, movesOf, otherPart, type StoredMatch } from "./job-common.server.ts";

// The parts of a preview: what goes in, and what stands in its way.

export async function toInput(item: JobItem): Promise<PreviewInput> {
  let mtime = new Date(0);
  let birthtime = new Date(0);
  try {
    const st = await fs.stat(onDisk(item.sourcePath));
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
    // The album's own files are not this track's: `planAlbums` puts them back
    companions: item.companions.filter((c) => !c.album).map((c) => ({ path: c.from, suffix: c.suffix ?? "" })),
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

/**
 * `{imdb}`, `{collection}` and the like in the template: the matches need the details of their title. Undefined when
 * there was nothing to ask for; else that took a while, and `changed` says whether a file got another match meanwhile.
 */
export async function loadDetailsFor(
  deps: JobServiceDeps,
  job: { id: number; config: JobConfig },
  items: JobItem[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ changed: boolean } | undefined> {
  const config = previewConfig(job.config);
  const need = (m: MatchResult) =>
    m.best &&
    missingDetails(templateFor(config, m.best.kind === "series" ? "episode" : m.best.kind === "album" ? "track" : "movie"), m.best);
  const open = items.flatMap((item) => {
    const match = item.matchJson as StoredMatch | null;
    const what = match && !item.excluded && !item.overrideTarget && need(match);
    return what ? [{ item, match, what }] : [];
  });
  if (!open.length) return undefined;
  const settings = getSettings(deps.db);
  // The source that gave the match, whatever the settings name by now: its ID is another title elsewhere
  const sources = new Set(open.map((o) => o.match.best!.provider));
  let loaded = 0;
  await Promise.all(
    [...sources].map(async (name) => {
      const own = open.filter((o) => o.match.best!.provider === name);
      const provider = deps.provider(settings, { series: name as SeriesProvider, movies: name as SeriesProvider });
      if (!provider) {
        for (const { match } of own) match.detailsFailed = "noSource";
        return;
      }
      for (const what of ["full", "ids"] as const) {
        const matches = own.filter((o) => o.what === what).map((o) => o.match);
        let prev = 0;
        await loadDetails(matches, provider, {
          language: job.config.language ?? settings.language,
          full: what === "full",
          onError: (err, title) => deps.log.error({ err, jobId: job.id, title }, "Metadata source did not give the details of a title"),
          onProgress: onProgress
            ? (done) => {
                loaded += done - prev;
                prev = done;
                onProgress(loaded, open.length);
              }
            : undefined,
        });
      }
    }),
  );
  let changed = false;
  deps.db.transaction(() => {
    for (const { item, match } of open) {
      const now = getItem(deps.db, item.id)?.matchJson as StoredMatch | null | undefined;
      // Another match was chosen meanwhile: these details are not about it
      if (now?.best?.id !== match.best!.id || now.best.kind !== match.best!.kind || now.best.provider !== match.best!.provider) {
        changed = true;
        continue;
      }
      const { ids, details, detailsLoaded } = match.best!;
      updateItem(deps.db, item.id, {
        matchJson: { ...now, best: { ...now.best, ids, details, detailsLoaded }, detailsFailed: match.detailsFailed },
      });
    }
  });
  return { changed };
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
export async function markExisting(items: PreviewItem[], action: Action, circles = false) {
  const there = new Set<PreviewItem>();
  await mapLimit(items, FS_CONCURRENCY, async (item) => {
    if (item.target && item.target !== item.source && (await exists(item.target))) there.add(item);
  });
  // In the order of the run: a name that another file of the job really gives up is free by then
  const free = new Leaving();
  // Names that go round in a circle (two files swapped) are free too: the run parks one of them first
  if (circles && action !== "copy") {
    let going = items.filter((i) => i.state === "ready" && !i.conflict && i.target);
    for (let before = 0; before !== going.length; ) {
      before = going.length;
      const leaving = new Set(going.flatMap((i) => movesOf(i).map((m) => pathKey(m.from))));
      going = going.filter((i) => !there.has(i) || leaving.has(pathKey(i.target!)));
    }
    // Each of them really moves then, and in a circle no order says who is first
    if (circleBreakers(going, movesOf).size) for (const item of going) for (const { from } of movesOf(item)) free.add(from);
  }
  for (const item of orderMoves(items, movesOf)) {
    if (!item.conflict && there.has(item) && !(await free.has(item.target!))) {
      item.conflict = "exists";
      item.reasons = [...item.reasons, TARGET_EXISTS];
    }
    if (action !== "copy" && item.state === "ready" && !item.conflict)
      for (const { from, to } of movesOf(item)) if (from !== to) free.add(from);
  }
}

const partOf = (p: Parsed) => p.part ?? p.partHint;
/** A word (Teil, Part, CD) or a letter (S01E05b) names a part; a bare number ("Apollo.2.German") can be the title's. */
const namesPart = (p: Parsed) => p.part !== undefined || p.partNamed === true;

/** Whether `parsed` is another part of the episode than the file at `target`, which came from `there`. */
function differs(parsed: Parsed | null, there: Parsed | null | undefined, target: string): boolean {
  if (!parsed) return false;
  // Not in the history: only its name can tell, and that has the title of the episode in it.
  if (!there) return namesPart(parsed) && partOf(parse(target)) !== partOf(parsed);
  const [one, two] = [partOf(parsed), partOf(there)];
  if (one === two) return false;
  return (one !== undefined && two !== undefined) || namesPart(parsed) || namesPart(there);
}

/** With its folder: scene releases have the part only there, "….Teil.1-GRP/grp-show-s01e01.mkv". */
const inFolder = (file: string) => path.join(path.basename(path.dirname(file)), path.basename(file));

/**
 * The file at the target is another part of the episode ("Teil 1", and now "Teil 2" from a job of its
 * own): not a worse version of this one, so it must not be replaced by it. Returns the reason for the user.
 */
export function isOtherPart(db: Db, target: string, parsed: Parsed | null): string | undefined {
  const there = findDoneItemByTarget(db, target);
  return differs(parsed, there?.parsedJson, target) ? otherPart(inFolder(there?.sourcePath ?? target)) : undefined;
}

/** The same for a subtitle at the target: it belongs to the file it came with. */
export function isOfOtherPart(db: Db, companion: string, parsed: Parsed | null): string | undefined {
  const there = findItemByOperation(db, companion);
  return differs(parsed, there?.parsedJson, companion) ? otherPart(inFolder(there?.sourcePath ?? companion)) : undefined;
}

/** An approval counts for replacing another part only when exactly that was on screen, for this target. */
const approvedReplacing = (item: JobItem, target: string, reason: string) =>
  item.approved && item.reasons.includes(reason) && item.targetPath === target;

/**
 * Another part at the target waits for the user when the job would replace it; `items` belong to the
 * previews. Returns the files whose earlier approval meant something else.
 */
export async function markOtherParts(db: Db, previews: PreviewItem[], items: JobItem[]): Promise<Set<number>> {
  const outdated = new Set<number>();
  for (const [i, p] of previews.entries()) {
    const item = items[i]!;
    if (p.state === "skipped") continue;
    // Two versions in one job are a "duplicate", and the other part may be at their target as well.
    if (p.conflict !== "exists" && !(p.conflict === "duplicate" && (await exists(p.target!)))) continue;
    // The history has the real path, also behind a link.
    const reason = isOtherPart(db, await realpathOrName(p.target!), item.parsedJson);
    if (!reason) continue;
    // First: the inbox shows this reason.
    p.reasons = [reason, ...p.reasons];
    if (approvedReplacing(item, p.target!, reason)) continue;
    p.state = "needs_review";
    p.reasons = p.reasons.filter((r) => r !== APPROVED);
    if (item.approved) outdated.add(item.id);
  }
  return outdated;
}
