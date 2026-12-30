import * as fs from "node:fs/promises";
import * as path from "node:path";
import { CONFLICT_POLICIES, resolveInRoots, trackLanguage, WATCH_ACTIONS } from "@namarr/core";
import { langOf, msg } from "@namarr/core/i18n";
import {
  allowedRoots,
  createWatchFolder,
  dashboardStats,
  deleteOverride,
  deleteWatchFolder,
  FOLDER_KINDS,
  FORMAT_KINDS,
  type FolderKind,
  findFormat,
  getSettings,
  inboxCountUnder,
  inboxGroups,
  inboxItems,
  inboxShares,
  jobOutcomes,
  type LibraryFolder,
  listActionHistory,
  listInbox,
  listJobHistory,
  listJobs,
  listOverrides,
  listWatchFolders,
  MEDIA_TYPES,
  MOVIE_PROVIDERS,
  NOTIFICATION_EVENTS,
  SERIES_PROVIDERS,
  type Settings,
  setSettings,
  type Targets,
  updateWatchFolder,
} from "@namarr/db";
import { hasFpcalc } from "@namarr/providers";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { AUTO_APPROVE, HISTORY_PAGE, INBOX_PAGE } from "~/lib/constants";
import {
  actionFilterInput,
  actionHistoryInput,
  approveInboxInput,
  assignInboxInput,
  browseInput,
  ignoreInboxInput,
  jobHistoryInput,
  testSourceInput,
} from "~/lib/inputs";
import { rulesSchema } from "~/lib/schemas";
import { authMethod } from "~/server/auth.server";
import * as commands from "~/server/commands.server";
import { desktop } from "~/server/desktop.server";
import { downloadsNeedingYou } from "~/server/downloads.server";
import { firstSteps } from "~/server/first-steps.server";
import { formatFiles, ownFormatFile } from "~/server/format-files.server";
import { prepareUndo, runPreparedUndo } from "~/server/history.server";
import { libraryFormat } from "~/server/infer.server";
import { checkLibrary, checkNotification } from "~/server/notify.server";
import { forbiddenFolder, pathsOutsideRoots } from "~/server/paths.server";
import { ruleProblem } from "~/server/rule-problem.server";
import { hideAccess, hideTokens, restoreAccess, restoreToken } from "~/server/secrets.server";
import { testAcoustId, testSource } from "~/server/source-test.server";
import { isOn, testSubtitles } from "~/server/subtitles.server";
import { existingFiles } from "~/server/watch.server";
import { authed } from "./middleware";

const id = z.number().int().positive();

// ---------- dashboard ----------

export const getDashboard = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => {
    const stats = dashboardStats(rt.db);
    const downloads = downloadsNeedingYou(rt);
    const folders = listWatchFolders(rt.db);
    const jobs = listJobs(rt.db, 5);
    const outcomes = jobOutcomes(
      rt.db,
      jobs.map((j) => j.id),
    );
    return {
      stats,
      /** Failed downloads and captchas: they need the user like the files of the inbox. */
      downloads,
      inbox: listInbox(rt.db, 4),
      inboxTotal: stats.inboxOpen,
      /** The open inbox as sure, to check and without a match: the bar on the start page. */
      inboxShares: inboxShares(rt.db, AUTO_APPROVE),
      // Counted in the database: right with more than a page of entries too.
      watchFolders: folders.map((f) => ({ ...f, inboxCount: inboxCountUnder(rt.db, f.path) })),
      jobs: jobs.map((j) => ({ ...j, outcome: outcomes.get(j.id)?.row.outcome })),
      /** No folders yet: namarr can neither find files nor put them anywhere. */
      noFolders: !getSettings(rt.db).folders.length,
      firstSteps: firstSteps(rt),
      server: { host: `${rt.env.host}:${rt.env.port}`, demo: rt.env.demo },
    };
  });

// ---------- folders ----------

const targetsSchema = z.object({
  movie: z.string().optional(),
  series: z.string().optional(),
  music: z.string().optional(),
  other: z.string().optional(),
});

/** A profile's or watch folder's own targets must lie inside the allowed folders. */
async function resolveTargetsIn(targets: Targets, roots: string[]): Promise<Targets> {
  const out: Targets = {};
  for (const key of ["movie", "series", "music", "other"] as const) if (targets[key]) out[key] = await resolveInRoots(targets[key]!, roots);
  return out;
}

/** Folders without a kind carry no default; of each kind one default at most (the first marked). */
export function normalizeFolders(folders: LibraryFolder[]): LibraryFolder[] {
  const seen = new Set<FolderKind>();
  return folders.map(({ default: isDefault, ...f }) => {
    const keep = isDefault && f.kind !== "folder" && !seen.has(f.kind);
    if (keep) seen.add(f.kind);
    return keep ? { ...f, default: true } : f;
  });
}

// ---------- folder browser ----------

export const browseFolder = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(browseInput)
  .handler(async ({ data, context: { rt } }) => commands.browseFolder(rt, data));

// ---------- inbox ----------

export const getInbox = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ groups: z.number().int().min(1).max(1_000_000).optional() }).optional())
  .handler(async ({ data, context: { rt } }) => {
    const { total, sure, groups } = inboxGroups(rt.db, AUTO_APPROVE);
    const shown = groups.slice(0, data?.groups ?? INBOX_PAGE);
    // One file of each group in full: a group of one is that file, and the match picker starts from it.
    const first = new Map(
      inboxItems(
        rt.db,
        shown.map((g) => g.itemIds[0]!),
      ).map((e) => [e.item.id, e]),
    );
    return {
      /** The downloads view: only with Quasarr, and its number is what needs the user. */
      downloads: rt.quasarr.isConfigured() ? downloadsNeedingYou(rt) : null,
      total,
      sure,
      more: groups.length - shown.length,
      groups: shown.flatMap((g) => {
        const entry = first.get(g.itemIds[0]!);
        return entry ? [{ ...g, first: entry }] : [];
      }),
    };
  });

/** The files of an opened group. */
export const getInboxItems = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ itemIds: z.array(id).max(INBOX_PAGE) }))
  .handler(async ({ data, context: { rt } }) => inboxItems(rt.db, data.itemIds));

export const ignoreInbox = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(ignoreInboxInput)
  .handler(async ({ data, context: { rt } }) => commands.ignoreInbox(rt, data));

export const assignInbox = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(assignInboxInput)
  .handler(async ({ data, context: { rt } }) => commands.assignInbox(rt, data));

/** Approve: mark ready and execute with the job's action. */
export const approveInbox = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(approveInboxInput)
  .handler(async ({ data, context: { rt } }) => commands.approveInbox(rt, data));

// ---------- history ----------

const instants = <T extends { from?: string; to?: string }>({ from, to, ...rest }: T) => ({
  ...rest,
  from: from ? new Date(from) : undefined,
  to: to ? new Date(to) : undefined,
});

export const listActions = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(actionHistoryInput)
  .handler(async ({ data: { limit, ...filter }, context: { rt } }) => listActionHistory(rt.db, instants(filter), limit ?? HISTORY_PAGE));

export const listJobsHistory = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(jobHistoryInput)
  .handler(async ({ data: { limit, ...filter }, context: { rt } }) => listJobHistory(rt.db, instants(filter), limit ?? HISTORY_PAGE));

/** The question "take all of these back?": fixes what they are, and answers with their number. */
export const prepareActionUndo = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(actionFilterInput)
  .handler(async ({ data, context: { rt } }) => prepareUndo(rt, instants(data)));

export const runActionUndo = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ key: z.string().uuid() }))
  .handler(async ({ data, context: { rt } }) => runPreparedUndo(rt, data.key));

// ---------- naming formats ----------

/** Built-in formats (with the presets) are fixed; own ones are saved as a whole with the defaults. */
export const saveFormats = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      formats: z.array(
        z.object({
          id: z.string().regex(/^f-[a-z0-9]+$/),
          name: z.string().trim().min(1).max(100),
          kind: z.enum(FORMAT_KINDS),
          template: z.string().trim().min(1).max(500),
        }),
      ),
      defaultFormats: z.object({ movie: z.string().optional(), series: z.string().optional(), album: z.string().optional() }),
    }),
  )
  .handler(async ({ data, context: { rt } }) => {
    const formats = data.formats.map((f) => ({ id: f.id, name: f.name, kind: f.kind, template: f.template }));
    if (new Set(formats.map((f) => f.id)).size !== formats.length) throw new Error(msg("formats_error_duplicate"));
    // A format a watch folder renames with cannot go: the folder would silently use another one.
    const gone = (fid?: string) => Boolean(fid?.startsWith("f-")) && !formats.some((f) => f.id === fid);
    const users = listWatchFolders(rt.db).filter(
      (w) => gone(w.options.formats?.movie) || gone(w.options.formats?.series) || gone(w.options.formats?.album),
    );
    if (users.length) throw new Error(msg("formats_error_inUse", { users: users.map((w) => w.name).join(", ") }));
    // A default that no longer exists falls back to Jellyfin.
    const defaultFormats = Object.fromEntries(
      FORMAT_KINDS.flatMap((kind) => (findFormat({ formats }, kind, data.defaultFormats[kind]) ? [[kind, data.defaultFormats[kind]]] : [])),
    );
    setSettings(rt.db, { formats, defaultFormats });
    return { ok: true };
  });

// ---------- rule sets ----------

/** Named rule stacks, saved as a whole like the own formats. */
export const saveRuleSets = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      ruleSets: z
        .array(z.object({ id: z.string().regex(/^r-[a-z0-9]+$/), name: z.string().trim().min(1).max(100), rules: rulesSchema }))
        .max(200),
    }),
  )
  .handler(async ({ data, context: { rt } }) => {
    // The ids the rule stack gives each rule are not kept: a loaded copy gets new ones.
    const ruleSets = data.ruleSets.map((r) => ({ id: r.id, name: r.name, rules: r.rules.map(({ id: _, ...rule }) => rule) }));
    if (new Set(ruleSets.map((r) => r.id)).size !== ruleSets.length) throw new Error(msg("ruleSets_error_duplicate"));
    // A set a watch folder polishes with cannot go: the folder would silently rename without it.
    const users = listWatchFolders(rt.db).filter((w) => w.options.ruleSet && !ruleSets.some((r) => r.id === w.options.ruleSet));
    if (users.length) throw new Error(msg("ruleSets_error_inUse", { users: users.map((w) => w.name).join(", ") }));
    setSettings(rt.db, { ruleSets });
    return { ok: true };
  });

/** The format of an existing library, from one of its files (checked against more of them). */
export const inferLibraryFormat = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ path: z.string().min(1).max(4096) }))
  .handler(async ({ data, context: { rt } }) => libraryFormat(rt, data.path));

/** Files of the library to show a format on. */
export const getFormatFiles = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ kind: z.enum(FORMAT_KINDS) }))
  .handler(async ({ data, context: { rt } }) => formatFiles(rt, data.kind));

/** A file of the user's choice, recognised like in the workbench. */
export const recognizeFormatFile = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ kind: z.enum(FORMAT_KINDS), path: z.string().min(1).max(4096) }))
  .handler(async ({ data, context: { rt } }) => ownFormatFile(rt, data.kind, data.path));

// ---------- watch folders ----------

export const getWatchFolders = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => {
    const settings = getSettings(rt.db);
    return listWatchFolders(rt.db).map((folder) => ({ ...folder, problem: ruleProblem(settings, folder) }));
  });

export const saveWatchFolder = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      id: id.optional(),
      name: z.string().min(1).max(100),
      path: z.string().min(1),
      targets: targetsSchema,
      options: z.object({
        media: z.enum(MEDIA_TYPES).optional(),
        formats: z.object({ movie: z.string().optional(), series: z.string().optional(), album: z.string().optional() }).optional(),
        provider: z.enum(SERIES_PROVIDERS).optional(),
        action: z.enum(WATCH_ACTIONS).optional(),
        conflictPolicy: z.enum(CONFLICT_POLICIES).optional(),
        ruleSet: z.string().max(40).optional(),
        poll: z.boolean().optional(),
        unpack: z.boolean().optional(),
        tags: z.boolean().optional(),
        cover: z.boolean().optional(),
      }),
      autoThreshold: z.number().min(0).max(1).nullable(),
      stableSeconds: z.number().int().min(1).max(3600),
      enabled: z.boolean(),
    }),
  )
  .handler(async ({ data: { id: folderId, ...values }, context: { rt } }) => {
    const roots = allowedRoots(getSettings(rt.db));
    values.path = await resolveInRoots(values.path, roots);
    values.targets = await resolveTargetsIn(values.targets, roots);
    const saved = folderId ? updateWatchFolder(rt.db, folderId, values) : createWatchFolder(rt.db, values);
    await rt.watch.reload();
    return saved;
  });

/** How many files already lie in a watch folder: they are left alone, the page offers a preview of them. */
export const countExisting = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ id }))
  .handler(async ({ data, context: { rt } }) => {
    const folder = listWatchFolders(rt.db).find((f) => f.id === data.id);
    return folder ? (await existingFiles(rt.db, folder)).length : 0;
  });

export const previewExisting = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ id }))
  .handler(async ({ data, context: { rt } }) => ({ jobId: (await commands.previewWatchFolder(rt, data.id)).id }));

export const removeWatchFolder = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ id }))
  .handler(async ({ data, context: { rt } }) => {
    deleteWatchFolder(rt.db, data.id);
    await rt.watch.reload();
    return { ok: true };
  });

// ---------- settings ----------

/** `nas:8096` is a valid URL too, with the scheme "nas". */
const httpUrl = z.url({ protocol: /^https?$/, error: msg("settings_error_url") });

const notificationInput = z.object({
  kind: z.enum(["ntfy", "gotify", "telegram", "discord", "webhook"]),
  url: httpUrl,
  token: z.string().max(500).optional(),
  events: z.array(z.enum(NOTIFICATION_EVENTS)).optional(),
});

/** Sends a test message to a target as entered (not saved yet). */
export const testNotification = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(notificationInput.extend({ url: z.string().max(2000) }))
  .handler(async ({ data, context: { rt } }) => {
    const { language, notifications } = getSettings(rt.db);
    return checkNotification(restoreToken(data, notifications), langOf(language));
  });

/** Tests a library refresh target as entered (not saved yet), without refreshing it. */
export const testLibraryRefresh = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ kind: z.enum(["jellyfin", "plex", "emby"]), url: z.string().max(2000), token: z.string().max(500) }))
  .handler(async ({ data, context: { rt } }) => checkLibrary(restoreToken(data, getSettings(rt.db).libraryRefresh)));

/** Asks a metadata source with the access as entered (not saved yet). */
export const testSourceFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(testSourceInput)
  .handler(async ({ data, context: { rt } }) => testSource(rt, data));

const subtitleInput = z.object({
  enabled: z.boolean(),
  languages: z.array(z.string().regex(/^[a-z]{2}(-[a-z]{2})?$/)).max(30),
  apiKey: z.string().trim().max(500),
  user: z.string().trim().max(200),
  password: z.string().max(500),
  identify: z.boolean().optional(),
  adjust: z.boolean().optional(),
});

/** Signs in to OpenSubtitles with the access as entered (not saved yet). */
export const testSubtitlesFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(subtitleInput)
  .handler(async ({ data, context: { rt } }) => {
    const access = restoreAccess(data, getSettings(rt.db).subtitles);
    return testSubtitles(rt.subtitleSource(access), access);
  });

/** Asks AcoustID with the keys as entered; an empty field means the stored one. */
export const testAcoustIdFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ apiKey: z.string().max(100), userKey: z.string().max(100) }))
  .handler(async ({ data, context: { rt } }) => testAcoustId(rt, data));

/** Whether fpcalc, which AcoustID needs, is there. */
export const getAcoustIdFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => ({ fpcalc: await hasFpcalc(rt.env.fpcalc) }));

const quasarrInput = z.object({
  url: z.union([httpUrl, z.literal("")]),
  apiKey: z.string().trim().max(500),
  pathMap: z
    .array(z.tuple([z.string().min(1).max(1000), z.string().min(1).max(1000)]))
    .max(50)
    .optional(),
  afterImport: z.enum(["keep", "remove", "delete"]).optional(),
});

const sameQuasarrUrl = (a?: string, b?: string) => Boolean(a && b && a.trim().replace(/\/+$/, "") === b.trim().replace(/\/+$/, ""));

/** Tests a Quasarr connection as entered (not saved yet). */
export const testQuasarrFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ url: httpUrl, apiKey: z.string().max(500) }))
  .handler(async ({ data, context: { rt } }) => {
    const stored = getSettings(rt.db).quasarr;
    const apiKey = data.apiKey.trim() || (sameQuasarrUrl(data.url, stored?.url) ? stored?.apiKey || "" : "");
    return rt.quasarr.testConnection({ url: data.url, apiKey });
  });

export const hideFirstSteps = createServerFn({ method: "POST" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => {
    setSettings(rt.db, { firstStepsHidden: true });
    return { ok: true };
  });

const mask = (key?: string) => (key ? `${key.slice(0, 4)}…${key.slice(-4)}` : undefined);

export const getSettingsFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => {
    const s = getSettings(rt.db);
    return {
      ...s,
      tmdbApiKey: mask(s.tmdbApiKey),
      hasTmdbKey: Boolean(s.tmdbApiKey),
      tvdbApiKey: mask(s.tvdbApiKey),
      hasTvdbKey: Boolean(s.tvdbApiKey),
      tvdbPin: s.tvdbPin ? "••••" : undefined,
      // No part of it: it is as short as what would be shown
      omdbApiKey: undefined,
      hasOmdbKey: Boolean(s.omdbApiKey),
      acoustidApiKey: undefined,
      hasAcoustidKey: Boolean(s.acoustidApiKey),
      acoustidUserKey: undefined,
      hasAcoustidUserKey: Boolean(s.acoustidUserKey),
      libraryRefresh: hideTokens(s.libraryRefresh),
      notifications: hideTokens(s.notifications),
      subtitles: hideAccess(s.subtitles),
      quasarr: s.quasarr ? { ...s.quasarr, apiKey: "" } : undefined,
      hasQuasarrKey: Boolean(s.quasarr?.apiKey),
      demo: rt.env.demo,
    };
  });

export const saveSettings = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      tmdbApiKey: z.string().max(500).optional(),
      tvdbApiKey: z.string().max(500).optional(),
      tvdbPin: z.string().max(100).optional(),
      omdbApiKey: z.string().max(100).optional(),
      acoustidApiKey: z.string().max(100).optional(),
      acoustidUserKey: z.string().max(100).optional(),
      themeDownload: z.boolean().optional(),
      anidbClient: z
        .string()
        .max(50)
        .regex(/^[a-z0-9]*$/i, msg("settings_error_anidbClient"))
        .optional(),
      anidbClientVersion: z.string().max(10).optional(),
      seriesProvider: z.enum(SERIES_PROVIDERS).optional(),
      movieProvider: z.enum(MOVIE_PROVIDERS).optional(),
      language: z.string().max(20).optional(),
      folders: z
        .array(
          z.object({
            path: z.string().min(1),
            name: z.string().min(1).max(100),
            kind: z.enum(FOLDER_KINDS),
            default: z.boolean().optional(),
          }),
        )
        .optional(),
      notifications: z.array(notificationInput).optional(),
      publicUrl: z.union([httpUrl, z.literal("")]).optional(),
      libraryRefresh: z.array(z.object({ kind: z.enum(["jellyfin", "plex", "emby"]), url: httpUrl, token: z.string() })).optional(),
      subtitles: subtitleInput.optional(),
      libraryScanHours: z.number().int().min(0).max(720).optional(),
      /** Languages whose audio tracks are never suggested for removal. */
      keepLanguages: z.array(z.string().max(20)).max(50).optional(),
      checksums: z
        .object({
          enabled: z.boolean(),
          from: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
          to: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
          days: z.number().int().min(1).max(730),
          mbPerSec: z.number().positive().max(10_000).optional(),
        })
        .optional(),
      quasarr: quasarrInput.optional(),
    }),
  )
  .handler(async ({ data, context: { rt } }) => {
    if (data.folders) {
      for (const f of data.folders) {
        if (!path.isAbsolute(f.path)) throw new Error(msg("settings_error_rootNotAbsolute", { path: f.path }));
        const st = await fs.stat(f.path).catch(() => undefined);
        if (!st?.isDirectory()) throw new Error(msg("settings_error_rootMissing", { path: f.path }));
        if (await forbiddenFolder(f.path, rt.env.configDir)) throw new Error(msg("settings_error_folderForbidden", { path: f.path }));
      }
      data.folders = normalizeFolders(data.folders);
      // A folder still used by a watch folder cannot go: it would point nowhere.
      const users = await pathsOutsideRoots(allowedRoots({ folders: data.folders }), listWatchFolders(rt.db));
      if (users.length) {
        const first = users[0]!;
        throw new Error(msg("settings_error_folderInUse", { path: first.path, users: [...new Set(users.map((u) => u.name))].join(", ") }));
      }
    }
    // An empty secret field keeps what is stored; "-" removes it.
    const stored = getSettings(rt.db);
    const secret = (key: "tmdbApiKey" | "tvdbApiKey" | "tvdbPin" | "omdbApiKey" | "acoustidApiKey" | "acoustidUserKey") =>
      data[key] === "-" ? undefined : data[key] || stored[key];
    const subtitles = restoreAccess(data.subtitles ?? stored.subtitles, stored.subtitles);
    if (subtitles.enabled && !isOn(subtitles)) throw new Error(msg("subtitles_error_access"));
    if (subtitles.identify && !subtitles.apiKey) throw new Error(msg("subtitles_error_identifyKey"));
    let quasarr = stored.quasarr;
    if (data.quasarr !== undefined) {
      const url = data.quasarr.url.trim();
      const keptKey = sameQuasarrUrl(url, stored.quasarr?.url) ? stored.quasarr?.apiKey || "" : "";
      const apiKey = data.quasarr.apiKey === "-" ? "" : data.quasarr.apiKey || keptKey;
      quasarr = url
        ? {
            url,
            apiKey,
            pathMap: data.quasarr.pathMap?.length ? data.quasarr.pathMap : undefined,
            afterImport: data.quasarr.afterImport ?? "keep",
          }
        : undefined;
    }
    const patch: Partial<Settings> = {
      ...data,
      libraryRefresh: (data.libraryRefresh ?? stored.libraryRefresh).map((t) => restoreToken(t, stored.libraryRefresh)),
      notifications: (data.notifications ?? stored.notifications).map((t) => restoreToken(t, stored.notifications)),
      subtitles,
      quasarr,
      libraryScanHours: data.libraryScanHours === undefined ? stored.libraryScanHours : data.libraryScanHours || undefined,
      tmdbApiKey: secret("tmdbApiKey"),
      tvdbApiKey: secret("tvdbApiKey"),
      tvdbPin: secret("tvdbPin"),
      omdbApiKey: secret("omdbApiKey")?.trim() || undefined,
      acoustidApiKey: secret("acoustidApiKey")?.trim() || undefined,
      acoustidUserKey: secret("acoustidUserKey")?.trim() || undefined,
      anidbClient: data.anidbClient === undefined ? stored.anidbClient : data.anidbClient || undefined,
      anidbClientVersion: data.anidbClientVersion === undefined ? stored.anidbClientVersion : data.anidbClientVersion || undefined,
      publicUrl: data.publicUrl === undefined ? stored.publicUrl : data.publicUrl || undefined,
      keepLanguages: data.keepLanguages ? [...new Set(data.keepLanguages.flatMap((l) => trackLanguage(l) ?? []))] : stored.keepLanguages,
    };
    setSettings(rt.db, patch);
    if (patch.themeDownload && !stored.themeDownload) void rt.themes.run();
    if (patch.omdbApiKey !== stored.omdbApiKey) {
      rt.omdb.cancel();
      rt.omdb.forget();
    }
    if (JSON.stringify(subtitles) !== JSON.stringify(stored.subtitles)) rt.subtitles.accessChanged();
    // A new key or source may answer what waits in the inbox for it
    void rt.jobs.retryUnavailable().catch((err) => rt.log.error({ err }, "Retry of the metadata source failed"));
    return { ok: true };
  });

// ---------- remembered matches ----------

export const getRemembered = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) =>
    listOverrides(rt.db).map(({ id, pattern, provider, externalId, title }) => ({ id, pattern, provider, externalId, title })),
  );

export const forgetMatch = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ data, context: { rt } }) => {
    deleteOverride(rt.db, data.id);
    return { ok: true };
  });

// ---------- shell ----------

export const getShellInfo = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => ({
    inboxOpen: dashboardStats(rt.db).inboxOpen + downloadsNeedingYou(rt),
    demo: rt.env.demo,
    // Signed in with a browser session; the desktop window signs in by itself and a proxy login
    // ends at the proxy: no logout there
    canLogout: !desktop() && authMethod(rt, getRequest().headers) === "session",
    desktop: Boolean(desktop()),
  }));

/** How many titles have a theme song, and what keeps the others from getting one. */
export const getThemesFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => rt.themes.status());
