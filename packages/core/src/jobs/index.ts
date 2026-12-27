import * as path from "node:path";
import { formatPath, missingDetails, presetTemplate, type SanitizeOptions, sanitizeSegment } from "../formatter/index.ts";
import { msg } from "../i18n.ts";
import { classify, type MatchResult, NO_MATCH } from "../matcher/index.ts";
import type { FileMeta } from "../metadata/index.ts";
import { pacer } from "../pace.ts";
import { applyRules, type Rule } from "../rules/index.ts";
import type { Companion, ScannedFile } from "../scanner/index.ts";
import type { Parsed } from "../types.ts";
import { folderOf } from "../unpack/names.ts";
import type { ItemState } from "./states.ts";

export * from "./states.ts";

export const APPROVED = msg("jobs_reason_approved");
const DETAILS_FAILED = msg("jobs_reason_detailsFailed");
const noDetails = ({ best, detailsFailed }: MatchResult) =>
  detailsFailed === "noSource" ? msg("jobs_reason_detailsNoSource", { source: msg(`providers_${best!.provider}`) }) : DETAILS_FAILED;
const DUPLICATE_TARGET = msg("jobs_reason_duplicateTarget");

export type Mode = "media" | "rules" | "both";

export type PreviewConfig = {
  mode: Mode;
  /** Template or preset id. Empty: preset `jellyfin`. */
  template?: { movie?: string; episode?: string; album?: string } | string;
  preset?: string;
  rules?: Rule[];
  /** One absolute folder every target goes under; wins over `targets`. Rule mode without it renames in place. */
  targetRoot?: string;
  /** Library folders by kind for matched files (media and both modes). */
  targets?: { movie?: string; series?: string; music?: string };
  autoThreshold?: number;
  sanitize?: SanitizeOptions;
};

export type PreviewInput = {
  file: ScannedFile;
  parsed: Parsed;
  match?: MatchResult;
  /** Manual override from the UI. */
  targetOverride?: string;
  excluded?: boolean;
  /** Approved by the user: ready regardless of confidence. */
  approved?: boolean;
  /** Data from inside the file, loaded only for rule stacks that read it. */
  meta?: FileMeta;
};

export type PreviewItem = {
  source: string;
  target?: string;
  state: ItemState;
  confidence: number;
  reasons: string[];
  companions: { from: string; to: string }[];
  conflict?: "duplicate" | "exists";
};

export function templateFor(config: PreviewConfig, kind: Parsed["kind"]["value"]): string {
  const t = config.template;
  if (typeof t === "string" && t.trim()) return t;
  if (t && typeof t === "object") {
    const chosen = kind === "episode" ? t.episode : kind === "track" ? t.album : t.movie;
    if (chosen?.trim()) return chosen;
  }
  return presetTemplate(config.preset ?? "jellyfin", kind);
}

function companionTarget(target: string, companion: Companion): string {
  const { dir, name } = path.parse(target);
  return path.join(dir, name + companion.suffix);
}

/**
 * Computes target paths for a set of files: template (media mode), rule stack, or both.
 * Pure: no disk access. Conflicts with existing files are checked by the caller.
 */
export function buildPreview(inputs: PreviewInput[], config: PreviewConfig): PreviewItem[] {
  return finishPreview(
    inputs.map((input) => previewItem(input, config)),
    inputs,
    config,
  );
}

/** {@link buildPreview} for thousands of files: other requests get their turn in between. */
export async function buildPreviewPaced(
  inputs: PreviewInput[],
  config: PreviewConfig,
  onProgress?: (done: number, total: number) => void,
): Promise<PreviewItem[]> {
  const breathe = pacer();
  const items: PreviewItem[] = [];
  for (const input of inputs) {
    items.push(previewItem(input, config));
    if (onProgress && (items.length % 100 === 0 || items.length === inputs.length)) onProgress(items.length, inputs.length);
    await breathe();
  }
  return finishPreview(items, inputs, config);
}

function previewItem({ file, parsed, match, targetOverride, excluded, approved }: PreviewInput, config: PreviewConfig): PreviewItem {
  const base: PreviewItem = { source: file.path, state: "parsed", confidence: 1, reasons: [], companions: [] };
  if (excluded) return { ...base, state: "skipped", reasons: [msg("jobs_reason_excluded")] };
  if (parsed.sample) return { ...base, state: "skipped", reasons: [msg("jobs_reason_sample")] };
  // Renamed like the movie, a trailer would take its place. A target typed by hand still counts.
  if (parsed.extra && config.mode !== "rules" && !targetOverride && !approved)
    return { ...base, state: "skipped", reasons: [msg("jobs_reason_extra")] };

  let relative: string | undefined;
  if (targetOverride) {
    relative = targetOverride;
    return {
      ...base,
      target: resolveTarget(relative, file, config),
      state: "ready",
      reasons: [msg("jobs_reason_setManually")],
    };
  }
  if (config.mode === "rules") {
    relative = path.basename(file.path);
    return { ...base, target: resolveTarget(relative, file, config), state: "ready" };
  }
  if (!match?.best) {
    return { ...base, state: "needs_review", confidence: match?.confidence ?? 0, reasons: match?.reasons ?? [NO_MATCH] };
  }
  const kind = match.best.kind === "series" ? "episode" : match.best.kind === "album" ? "track" : "movie";
  const template = templateFor(config, kind);
  // A name with a hole would be wrong for good: no name at all until the source has answered
  if (missingDetails(template, match.best, parsed.ids))
    return { ...base, state: "needs_review", confidence: match.confidence, reasons: [noDetails(match), ...match.reasons] };
  relative = formatPath(
    template,
    { parsed, match: match.best, episodes: match.episodes, track: match.track, original: path.basename(file.path) },
    config.sanitize,
  );
  const decision = classify(match.confidence, config.autoThreshold);
  const library = kind === "movie" ? config.targets?.movie : kind === "track" ? config.targets?.music : config.targets?.series;
  // No library folder for this kind (and none chosen for the job): renamed where it is, and said so.
  const noLibrary =
    !config.targetRoot && !library && config.targets
      ? [
          kind === "movie"
            ? msg("jobs_reason_noMovieLibrary")
            : kind === "track"
              ? msg("jobs_reason_noMusicLibrary")
              : msg("jobs_reason_noSeriesLibrary"),
        ]
      : [];
  const reasons = approved && decision !== "auto" ? [...match.reasons, APPROVED] : match.reasons;
  const targetRoot = config.targetRoot ?? library;
  return {
    ...base,
    target: resolveTarget(targetRoot ? relative : withoutOwnFolders(relative, file), file, { ...config, targetRoot }),
    state: decision === "auto" || approved ? "ready" : "needs_review",
    confidence: match.confidence,
    reasons: [...reasons, ...noLibrary],
  };
}

/** What needs all files: the rules, sidecars, and targets that two files share. */
function finishPreview(items: PreviewItem[], inputs: PreviewInput[], config: PreviewConfig): PreviewItem[] {
  if (config.mode !== "media" && config.rules?.length) {
    const indices = items.flatMap((item, i) => (item.target ? [i] : []));
    const withTarget = indices.map((i) => items[i]!);
    const renamed = applyRules(
      indices.map((i) => {
        const { file, meta } = inputs[i]!;
        return { path: items[i]!.target!, mtime: file.mtime, birthtime: file.birthtime, meta };
      }),
      config.rules,
    );
    withTarget.forEach((item, idx) => {
      // Rules may produce invalid names; sanitize the file name, keep the folders.
      const out = renamed[idx]!;
      item.target = path.join(path.dirname(out), sanitizeSegment(path.basename(out), config.sanitize));
    });
  }

  for (const [i, item] of items.entries()) {
    const file = inputs[i]!.file;
    if (item.target) item.companions = file.companions.map((c) => ({ from: c.path, to: companionTarget(item.target!, c) }));
  }
  markDuplicates(items, new Set(items.filter((_, i) => inputs[i]!.approved || inputs[i]!.targetOverride)));
  return items;
}

/**
 * Renamed where it is, a file that lies in the folders of its new name already stays in them, instead of getting the
 * same ones again below: "Dark (2017)/Season 01/x.mkv" is not to become "Dark (2017)/Season 01/Dark (2017)/Season 01/…".
 */
function withoutOwnFolders(relative: string, file: ScannedFile): string {
  if (path.isAbsolute(relative)) return relative;
  const folders = path.normalize(relative).split(path.sep);
  const own = folderOf(file.path).normalize("NFC").split(path.sep);
  for (let n = Math.min(folders.length - 1, own.length); n > 0; n--)
    if (folders.slice(0, n).join("/").normalize("NFC") === own.slice(-n).join("/")) return path.join(...folders.slice(n));
  return relative;
}

function resolveTarget(relative: string, file: ScannedFile, config: PreviewConfig): string {
  if (path.isAbsolute(relative)) return path.normalize(relative);
  const root = config.targetRoot ?? folderOf(file.path);
  return path.join(root, relative);
}

/**
 * Two files must never land on the same target. Which one is meant is for the user to say: all of them
 * wait, unless exactly one is `chosen` (approved or named by hand).
 */
export function markDuplicates(items: PreviewItem[], chosen: ReadonlySet<PreviewItem> = new Set()): void {
  const byTarget = new Map<string, PreviewItem[]>();
  for (const item of items) {
    if (!item.target || item.state === "skipped") continue;
    const key = item.target.normalize("NFC").toLowerCase();
    const same = byTarget.get(key);
    if (same) same.push(item);
    else byTarget.set(key, [item]);
  }
  for (const same of byTarget.values()) {
    if (same.length < 2) continue;
    const picked = same.filter((i) => chosen.has(i));
    for (const item of same) {
      item.conflict = "duplicate";
      if (picked.length === 1 && item === picked[0]) continue;
      item.state = "needs_review";
      if (!item.reasons.includes(DUPLICATE_TARGET)) item.reasons = [...item.reasons, DUPLICATE_TARGET];
    }
  }
}
