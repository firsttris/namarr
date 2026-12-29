import { ACTIONS, CONFLICT_POLICIES } from "@namarr/core";
import { ITEM_STATES, MEDIA_TYPES, SERIES_PROVIDERS } from "@namarr/db";
import { z } from "zod";
import { rulesSchema, templateSchema } from "~/lib/schemas";
import { HISTORY_MAX, HISTORY_SEARCH_MAX } from "./constants.ts";

/** Inputs shared by the server functions (UI) and the MCP tools (agents): one validation for both. */
export const id = z.number().int().positive();
const kinds = z.object({ movie: z.string().optional(), series: z.string().optional(), album: z.string().optional() });
const targetKinds = z.object({ movie: z.string().optional(), series: z.string().optional(), music: z.string().optional() });

export const createJobInput = z.object({
  paths: z.array(z.string().min(1)).min(1).max(2000),
  mode: z.enum(["media", "rules", "both"]).optional(),
  /** What is renamed: video (movies, series) or music (albums). Default: video. */
  media: z.enum(MEDIA_TYPES).optional(),
  /** Format ids per kind (unset: the defaults); `template` wins where given. */
  formats: kinds.optional(),
  preset: z.string().optional(),
  template: templateSchema.optional(),
  rules: rulesSchema.optional(),
  action: z.enum(ACTIONS).optional(),
  conflictPolicy: z.enum(CONFLICT_POLICIES).optional(),
  targetRoot: z.string().optional(),
  /** Library folders by kind (taken over when matching again); `null`: none. Unset: the profile's, else the defaults. */
  targets: targetKinds.nullable().optional(),
  order: z.enum(["aired", "dvd", "absolute"]).optional(),
  provider: z.enum(SERIES_PROVIDERS).optional(),
  language: z.string().optional(),
  recursive: z.boolean().optional(),
  /** Also list the videos in archives (rar, zip, 7z); they are unpacked when the job runs. */
  unpack: z.boolean().optional(),
});

export const jobItemsInput = z.object({
  jobId: id,
  states: z.array(z.enum(ITEM_STATES)).optional(),
  search: z.string().max(200).optional(),
  cursor: z.number().int().optional(),
  limit: z.number().int().min(1).max(5000).optional(),
});

export const updateItemInput = z.object({
  itemId: id,
  match: z.object({ id: z.string(), kind: z.enum(["movie", "series", "album"]) }).optional(),
  targetPath: z.string().max(4096).nullable().optional(),
  excluded: z.boolean().optional(),
  remember: z.boolean().optional(),
  approve: z.boolean().optional(),
  episodes: z
    .array(z.object({ season: z.number().int().min(0), episode: z.number().int().min(0) }))
    .min(1)
    .max(20)
    .optional(),
});

export const chooseMatchInput = z.object({
  jobId: id,
  itemIds: z.array(id).min(1).max(10_000),
  match: z.object({ id: z.string(), kind: z.enum(["movie", "series", "album"]) }),
  remember: z.boolean().optional(),
});

export const recomputeInput = z.object({
  jobId: id,
  mode: z.enum(["media", "rules", "both"]).optional(),
  preset: z.string().optional(),
  template: templateSchema.optional(),
  /** The formats the template came from (ids), shown in the workbench. */
  formats: kinds.optional(),
  rules: rulesSchema.optional(),
  /** One folder for every file; `null`: none. */
  targetRoot: z.string().min(1).nullable().optional(),
  /** "library": by kind into the library folders; `null`: none (in place unless `targetRoot`). */
  targets: z.literal("library").nullable().optional(),
});

export const executeJobInput = z.object({
  jobId: id,
  action: z.enum(ACTIONS).optional(),
  conflictPolicy: z.enum(CONFLICT_POLICIES).optional(),
  itemIds: z.array(id).optional(),
  /** Music: write tags into the files, fetch a cover where an album has none. */
  tags: z.boolean().optional(),
  cover: z.boolean().optional(),
  /** `runFingerprint` of the names on screen: the run is refused when the job holds others by now. */
  seen: z.string().max(20).optional(),
});

export const undoInput = z.object({
  jobId: id.optional(),
  itemIds: z.array(id).optional(),
  operationIds: z.array(id).optional(),
  since: z.string().datetime().optional(),
});

export const searchInput = z.object({
  q: z.string().min(1).max(200),
  kind: z.enum(["movie", "series", "album"]),
  year: z.number().int().optional(),
  jobId: id.optional(),
});

// scope "all": the whole file system, folders only, for choosing the folders themselves (settings).
export const browseInput = z.object({ path: z.string().optional(), scope: z.enum(["allowed", "all"]).optional() });

export const approveInboxInput = z.object({ itemIds: z.array(id).optional(), minConfidence: z.number().min(0).max(1).optional() });

export const ignoreInboxInput = z.object({ itemIds: z.array(id).min(1), undo: z.boolean().optional() });

export const assignInboxInput = z.object({
  itemIds: z.array(id).min(1),
  match: z.object({ id: z.string(), kind: z.enum(["movie", "series", "album"]) }),
  remember: z.boolean().optional(),
});

/** A metadata source with the access as entered in the settings, not saved yet. */
export const testSourceInput = z.object({
  source: z.enum(SERIES_PROVIDERS),
  tmdbApiKey: z.string().max(500).optional(),
  tvdbApiKey: z.string().max(500).optional(),
  tvdbPin: z.string().max(100).optional(),
  anidbClient: z.string().max(50).optional(),
  anidbClientVersion: z.string().max(10).optional(),
});

const period = { from: z.string().datetime().optional(), to: z.string().datetime().optional() };
const historyText = z.string().max(HISTORY_SEARCH_MAX).optional();
const historyLimit = z.number().int().min(1).max(HISTORY_MAX).optional();
/** The filters of the actions in the history page. */
export const actionFilterInput = z.object({
  ...period,
  state: z.enum(["done", "undone"]).optional(),
  action: z.string().max(40).optional(),
  search: historyText,
});
export const actionHistoryInput = actionFilterInput.extend({ limit: historyLimit });
export const jobHistoryInput = z.object({
  ...period,
  state: z.enum(["review", "done", "failed"]).optional(),
  type: z.enum(["download", "watch", "workbench", "check"]).optional(),
  search: historyText,
  limit: historyLimit,
});

export const historyInput = z.object({
  search: z.string().max(200).optional(),
  before: z.number().int().optional(),
  includeUndone: z.boolean().optional(),
  /** How many of the newest operations; the page asks for more on "Mehr laden". */
  limit: z.number().int().min(1).max(10_000).optional(),
});
