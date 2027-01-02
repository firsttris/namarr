import * as fs from "node:fs/promises";
import { parse, titleSimilarity } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import {
  allowedRoots,
  type Db,
  deleteQuasarrDownloadRow,
  getLibraryTitle,
  getQuasarrDownload,
  getSettings,
  listActiveQuasarrDownloads,
  listLibraryFiles,
  listQuasarrDownloads,
  markQuasarrDownloadImported,
  type QuasarrDownloadRow,
  type QuasarrSettings,
  resolveTargets,
  unlistQuasarrWish,
  upsertQuasarrDownload,
  type WishOf,
} from "@namarr/db";
import { episodeKey, episodesOf } from "~/lib/library-copies";
import { APP_VERSION } from "~/lib/version";
import { automaticConfig } from "./automation.server.ts";
import type { EventBus } from "./events.server.ts";
import { mapPath } from "./hook.server.ts";
import type { JobService } from "./jobs.server.ts";
import { insideRoots } from "./paths.server.ts";
import { downloadHint } from "./wishes.server.ts";

export type QuasarrConnectionTest = {
  ok: boolean;
  serverName?: string;
  serverVersion?: string;
  apiVersion?: string;
  healthStatus?: string;
  downloaderConnected?: boolean;
  searchAvailable?: { movies?: boolean; tv?: boolean };
  error?: string;
};

export type QuasarrReleaseItem = {
  id: string;
  title: string;
  source?: { key: string; language?: string | null };
  category?: { id: number; name: string };
  imdb_id?: string | null;
  size_bytes?: number | null;
  published_at?: string | null;
  published_at_estimated?: boolean;
  download?: {
    client?: string | null;
    archive_password_known?: boolean;
    interaction_known?: boolean;
  };
  warnings?: string[];
};

export type ParsedQuasarrRelease = {
  id: string;
  title: string;
  sourceKey?: string;
  sourceLanguage?: string | null;
  sizeBytes: number | null;
  publishedAt: string | null;
  resolution?: string;
  source?: string;
  videoCodec?: string;
  languages: string[];
  season?: number;
  episodes: number[];
  /** Human-readable mismatch reason code when the release appears to be another title or episode. */
  mismatch?: "wrong_title" | "wrong_season" | "wrong_episode";
  warnings: string[];
  interactionKnown: boolean;
};

export type QuasarrSearchResult = {
  items: ParsedQuasarrRelease[];
  complete: boolean;
  hasMore: boolean;
};

export type QuasarrApiDownload = {
  id: string;
  title: string;
  category: string;
  state: string;
  stage?: string | null;
  progress?: {
    total_bytes?: number | null;
    downloaded_bytes?: number | null;
    percent?: number | null;
    eta_seconds?: number | null;
  } | null;
  interaction_required?: boolean;
  interaction?: {
    type?: string;
    url?: string | null;
    message?: string | null;
  } | null;
  import_ready?: boolean;
  output_path?: string | null;
  error?: { code?: string; message?: string } | null;
  release_id?: string | null;
};

export type QuasarrPollStatus = {
  downloads: QuasarrDownloadRow[];
  downloaderConnected: boolean;
  error?: string;
};

export type SearchContext = {
  kind: "movie" | "series";
  title: string;
  imdbId: string;
  season?: number;
  episode?: number;
  absoluteEpisode?: number;
  airDate?: string;
  preferredLanguage?: string;
};

const RESOLUTION_RANK: Record<string, number> = {
  "2160p": 4,
  "1080p": 3,
  "720p": 2,
  "480p": 1,
};

const normalizeBaseUrl = (url: string) => url.trim().replace(/\/+$/, "");

/** Evaluates a Quasarr release title with namarr's parser and flags obvious mismatches. */
export function evaluateRelease(item: QuasarrReleaseItem, ctx: SearchContext): ParsedQuasarrRelease {
  const parsed = parse(`${item.title}.mkv`);
  let mismatch: ParsedQuasarrRelease["mismatch"];

  if (parsed.title && ctx.title) {
    const sim = titleSimilarity(parsed.title, ctx.title);
    if (sim < 0.65) mismatch = "wrong_title";
  }
  if (!mismatch && ctx.kind === "series") {
    if (ctx.absoluteEpisode !== undefined) {
      const found = [...parsed.episodes, ...(parsed.absolute !== undefined ? [parsed.absolute] : [])];
      if (found.length > 0 && !found.includes(ctx.absoluteEpisode)) {
        mismatch = "wrong_episode";
      }
    } else if (ctx.season !== undefined && parsed.season !== undefined && parsed.season !== ctx.season) {
      mismatch = "wrong_season";
    } else if (ctx.episode !== undefined && parsed.episodes.length > 0 && !parsed.episodes.includes(ctx.episode)) {
      mismatch = "wrong_episode";
    }
  }

  const languages = [...parsed.release.languages];
  if (!languages.length && item.source?.language) {
    languages.push(item.source.language.toLowerCase());
  }

  return {
    id: item.id,
    title: item.title,
    sourceKey: item.source?.key,
    sourceLanguage: item.source?.language ?? null,
    sizeBytes: item.size_bytes ?? null,
    publishedAt: item.published_at ?? null,
    resolution: parsed.release.resolution,
    source: parsed.release.source,
    videoCodec: parsed.release.videoCodec,
    languages,
    season: parsed.season,
    episodes: parsed.episodes,
    mismatch,
    warnings: item.warnings ?? [],
    interactionKnown: Boolean(item.download?.interaction_known),
  };
}

/** Sorts releases: fitting first, preferred language, higher resolution, then larger size. */
export function sortReleases(items: ParsedQuasarrRelease[], preferredLang = "de"): ParsedQuasarrRelease[] {
  const pref = preferredLang.slice(0, 2).toLowerCase();
  return [...items].sort((a, b) => {
    const aMismatch = a.mismatch ? 1 : 0;
    const bMismatch = b.mismatch ? 1 : 0;
    if (aMismatch !== bMismatch) return aMismatch - bMismatch;

    const aLang = a.languages.includes(pref) ? 1 : 0;
    const bLang = b.languages.includes(pref) ? 1 : 0;
    if (aLang !== bLang) return bLang - aLang;

    const aRes = RESOLUTION_RANK[a.resolution ?? ""] ?? 0;
    const bRes = RESOLUTION_RANK[b.resolution ?? ""] ?? 0;
    if (aRes !== bRes) return bRes - aRes;

    return (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0);
  });
}

/** Checks whether a parsed file clearly contradicts a Quasarr search hint (contradictions go to inbox). */
export function fileContradictsHint(filePath: string, hint: NonNullable<import("@namarr/db").JobConfig["hint"]>): boolean {
  const parsed = parse(filePath);
  if (parsed.title && hint.title) {
    const sim = titleSimilarity(parsed.title, hint.title);
    if (sim < 0.6) return true;
  }
  if (hint.kind === "series") {
    if (hint.season !== undefined && parsed.season !== undefined && parsed.season !== hint.season) return true;
    if (hint.episode !== undefined && parsed.episodes.length > 0 && !parsed.episodes.includes(hint.episode)) return true;
  }
  return false;
}

export class QuasarrClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;

  constructor(config: Pick<QuasarrSettings, "url" | "apiKey">, fetchFn: typeof fetch = fetch) {
    this.baseUrl = normalizeBaseUrl(config.url);
    this.apiKey = config.apiKey.trim();
    this.fetchFn = fetchFn;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      "X-Api-Key": this.apiKey,
      Accept: "application/json",
      "User-Agent": `namarr/${APP_VERSION}`,
      ...extra,
    };
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      ...init,
      headers: this.headers(init.headers as Record<string, string> | undefined),
      signal: init.signal ?? AbortSignal.timeout(65_000),
    });
    return res;
  }

  async testConnection(): Promise<QuasarrConnectionTest> {
    try {
      const infoRes = await this.request("/api/v1", { signal: AbortSignal.timeout(10_000) });
      if (!infoRes.ok) {
        return { ok: false, error: `HTTP ${infoRes.status}` };
      }
      const info = (await infoRes.json()) as {
        api_version?: string;
        server?: { name?: string; version?: string };
      };

      const [healthRes, catRes] = await Promise.all([
        this.request("/api/v1/health", { signal: AbortSignal.timeout(10_000) }).catch(() => undefined),
        this.request("/api/v1/categories", { signal: AbortSignal.timeout(10_000) }).catch(() => undefined),
      ]);

      let healthStatus: string | undefined;
      let downloaderConnected: boolean | undefined;
      if (healthRes?.ok) {
        const health = (await healthRes.json()) as {
          status?: string;
          checks?: Record<string, { ok?: boolean }>;
        };
        healthStatus = health.status;
        const checks = health.checks ?? {};
        const dlCheck = checks.jdownloader ?? checks.haul ?? checks.pyload ?? checks.downloader;
        if (dlCheck && typeof dlCheck.ok === "boolean") downloaderConnected = dlCheck.ok;
      }

      let searchAvailable: QuasarrConnectionTest["searchAvailable"];
      if (catRes?.ok) {
        const cats = (await catRes.json()) as {
          search?: { id: number; available?: boolean }[];
          categories?: { id: number; search?: { available?: boolean } }[];
        };
        const list = cats.categories ?? cats.search ?? [];
        const findAvail = (id: number) => {
          const entry = list.find((c) => c.id === id);
          if (!entry) return undefined;
          if ("search" in entry && entry.search && typeof entry.search.available === "boolean") return entry.search.available;
          if ("available" in entry && typeof entry.available === "boolean") return entry.available;
          return true;
        };
        searchAvailable = { movies: findAvail(2000), tv: findAvail(5000) };
      }

      return {
        ok: true,
        serverName: info.server?.name,
        serverVersion: info.server?.version,
        apiVersion: info.api_version,
        healthStatus,
        downloaderConnected,
        searchAvailable,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async searchReleases(ctx: SearchContext): Promise<QuasarrSearchResult> {
    const params = new URLSearchParams();
    params.set("category", ctx.kind === "movie" ? "2000" : "5000");
    params.set("imdb_id", ctx.imdbId);
    if (ctx.kind === "series") {
      if (ctx.absoluteEpisode !== undefined) {
        params.set("absolute_episode", String(ctx.absoluteEpisode));
      } else if (ctx.airDate) {
        params.set("air_date", ctx.airDate);
      } else if (ctx.season !== undefined) {
        params.set("season", String(ctx.season));
        if (ctx.episode !== undefined) params.set("episode", String(ctx.episode));
      }
    }

    const res = await this.request(`/api/v1/releases?${params.toString()}`);
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
      throw new Error(body.error?.message ?? body.error?.code ?? `Quasarr HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      items?: QuasarrReleaseItem[];
      complete?: boolean;
      has_more?: boolean;
    };
    const evaluated = (data.items ?? []).map((item) => evaluateRelease(item, ctx));
    return {
      items: sortReleases(evaluated, ctx.preferredLanguage ?? "de"),
      complete: data.complete !== false,
      hasMore: Boolean(data.has_more),
    };
  }

  async grabRelease(releaseId: string, category: "tv" | "movies"): Promise<QuasarrApiDownload> {
    const res = await this.request("/api/v1/downloads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ release_id: releaseId, download_category: category }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
      throw new Error(body.error?.message ?? body.error?.code ?? `Quasarr HTTP ${res.status}`);
    }
    const data = (await res.json()) as { download: QuasarrApiDownload };
    return data.download;
  }

  async listDownloads(
    ids: string[],
    etag?: string,
  ): Promise<
    | { notModified: true; etag?: string }
    | {
        notModified: false;
        etag?: string;
        items: QuasarrApiDownload[];
        missingIds: string[];
        downloaderConnected: boolean;
      }
  > {
    const params = new URLSearchParams();
    if (ids.length) params.set("ids", ids.slice(0, 200).join(","));
    const res = await this.request(`/api/v1/downloads?${params.toString()}`, {
      headers: etag ? { "If-None-Match": etag } : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 304) {
      return { notModified: true, etag: res.headers.get("etag") ?? etag };
    }
    if (!res.ok) {
      throw new Error(`Quasarr HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      items?: QuasarrApiDownload[];
      missing_ids?: string[];
      downloader_connected?: boolean;
    };
    return {
      notModified: false,
      etag: res.headers.get("etag") ?? undefined,
      items: data.items ?? [],
      missingIds: data.missing_ids ?? [],
      downloaderConnected: data.downloader_connected !== false,
    };
  }

  async deleteDownload(id: string, deleteData: boolean): Promise<void> {
    const res = await this.request(`/api/v1/downloads/${encodeURIComponent(id)}?delete_data=${deleteData ? "true" : "false"}`, {
      method: "DELETE",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(`Quasarr delete HTTP ${res.status}`);
    }
  }

  async retryDownload(id: string): Promise<QuasarrApiDownload> {
    const res = await this.request(`/api/v1/downloads/${encodeURIComponent(id)}/retry`, {
      method: "POST",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
      throw new Error(body.error?.message ?? body.error?.code ?? `Quasarr retry HTTP ${res.status}`);
    }
    const data = (await res.json()) as { download: QuasarrApiDownload };
    return data.download;
  }
}

type ServiceDeps = {
  db: Db;
  bus: EventBus;
  jobs: Pick<JobService, "create">;
  envPathMap: [string, string][];
  fetch?: typeof fetch;
  log: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
};

export class QuasarrService {
  private lastEtag?: string;
  private lastIdsKey = "";
  private downloaderConnected = true;
  private polling?: Promise<QuasarrPollStatus>;
  private readonly importing = new Set<string>();

  constructor(private readonly deps: ServiceDeps) {}

  private config(): QuasarrSettings | undefined {
    const q = getSettings(this.deps.db).quasarr;
    if (!q?.url?.trim() || !q?.apiKey?.trim()) return undefined;
    return q;
  }

  isConfigured(): boolean {
    return Boolean(this.config());
  }

  private client(override?: Pick<QuasarrSettings, "url" | "apiKey">): QuasarrClient {
    const cfg = override ?? this.config();
    if (!cfg?.url?.trim() || !cfg?.apiKey?.trim()) {
      throw new Error("Quasarr is not configured");
    }
    return new QuasarrClient(cfg, this.deps.fetch);
  }

  async testConnection(override?: Pick<QuasarrSettings, "url" | "apiKey">): Promise<QuasarrConnectionTest> {
    try {
      return await this.client(override).testConnection();
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async search(ctx: SearchContext): Promise<QuasarrSearchResult> {
    const settings = getSettings(this.deps.db);
    return this.client().searchReleases({
      ...ctx,
      preferredLanguage: ctx.preferredLanguage ?? settings.language,
    });
  }

  /** Whether the library still has a file of that film, season or episode. */
  has({ titleId, season, episode }: { titleId?: number; season?: number; episode?: number }): boolean {
    const files = titleId ? listLibraryFiles(this.deps.db, titleId) : [];
    if (season === undefined) return files.length > 0;
    if (episode === undefined) return files.some((f) => f.season === season);
    return files.some((f) => episodesOf(f).includes(episodeKey(season, episode)));
  }

  async grab(input: {
    releaseId: string;
    title: string;
    category: "tv" | "movies";
    titleId?: number;
    season?: number;
    episode?: number;
    /** To replace what the library has of it: compared first, nothing moves by itself. */
    wish?: boolean;
    /** The title looked for, where the library has none: the import is matched against it. */
    expected?: WishOf;
  }): Promise<QuasarrDownloadRow> {
    // A page left open: what was to be replaced may have been deleted meanwhile, and then nothing is loaded for it
    if (input.wish && !this.has(input)) throw new Error(msg("upgrade_error_changed"));
    const dl = await this.client().grabRelease(input.releaseId, input.category);
    const saved = upsertQuasarrDownload(this.deps.db, {
      id: dl.id,
      releaseId: input.releaseId,
      title: dl.title || input.title,
      category: dl.category || input.category,
      titleId: input.titleId ?? null,
      season: input.season ?? null,
      episode: input.episode ?? null,
      state: dl.state,
      stage: dl.stage ?? null,
      progressPercent: dl.progress?.percent ?? null,
      interactionUrl: dl.interaction?.url ?? null,
      outputPath: dl.output_path ?? null,
      importReady: Boolean(dl.import_ready),
      error: dl.error ? `${dl.error.code ?? "error"}: ${dl.error.message ?? ""}`.trim() : null,
      // `false`: an ordinary click, which takes a remembered wish of the same download back onto the list
      wish: Boolean(input.wish && input.titleId),
      expected: input.titleId ? undefined : input.expected,
    });
    this.lastEtag = undefined;
    this.deps.bus.emit({ type: "quasarr.updated" });
    return saved;
  }

  /** Maps a path from Quasarr's downloader using Quasarr pathMap first, then env pathMap. */
  mapOutputPath(outputPath: string): string {
    const cfg = this.config();
    const mapped = cfg?.pathMap?.length ? mapPath(outputPath, cfg.pathMap) : outputPath;
    return this.deps.envPathMap.length ? mapPath(mapped, this.deps.envPathMap) : mapped;
  }

  /** Polls tracked Quasarr downloads using `ids` and `ETag`, and triggers Stage 4 import when `import_ready`. */
  poll(): Promise<QuasarrPollStatus> {
    if (this.polling) return this.polling;
    const run = this.pollNow().finally(() => {
      if (this.polling === run) this.polling = undefined;
    });
    this.polling = run;
    return run;
  }

  private async pollNow(): Promise<QuasarrPollStatus> {
    const cfg = this.config();
    if (!cfg) return { downloads: [], downloaderConnected: true };

    const active = listActiveQuasarrDownloads(this.deps.db);
    if (!active.length) {
      this.lastEtag = undefined;
      this.lastIdsKey = "";
      return { downloads: listQuasarrDownloads(this.deps.db), downloaderConnected: this.downloaderConnected };
    }

    const ids = active.map((d) => d.id).sort();
    const idsKey = ids.join(",");
    if (idsKey !== this.lastIdsKey) {
      this.lastEtag = undefined;
      this.lastIdsKey = idsKey;
    }

    try {
      const res = await this.client(cfg).listDownloads(ids, this.lastEtag);
      this.lastEtag = res.etag;

      if (res.notModified) {
        // Even on 304 Not Modified, retry importing any already-ready download whose path may have appeared on disk.
        for (const tracked of active) {
          if (tracked.importReady && tracked.outputPath && !tracked.importedJobId) {
            await this.importDownload(tracked);
          }
        }
      } else {
        this.downloaderConnected = res.downloaderConnected;
        const byId = new Map(res.items.map((i) => [i.id, i]));

        for (const tracked of active) {
          const remote = byId.get(tracked.id);
          if (!remote) {
            if (res.missingIds.includes(tracked.id) && res.downloaderConnected) {
              upsertQuasarrDownload(this.deps.db, {
                ...tracked,
                state: "removed",
                importReady: false,
              });
            }
            continue;
          }

          const updated = upsertQuasarrDownload(this.deps.db, {
            id: tracked.id,
            releaseId: tracked.releaseId,
            title: remote.title || tracked.title,
            category: remote.category || tracked.category,
            titleId: tracked.titleId,
            season: tracked.season,
            episode: tracked.episode,
            state: remote.state,
            stage: remote.stage ?? null,
            progressPercent: remote.progress?.percent ?? null,
            interactionUrl: remote.interaction?.url ?? null,
            outputPath: remote.output_path ?? tracked.outputPath,
            importReady: Boolean(remote.import_ready),
            error: remote.error ? `${remote.error.code ?? "error"}: ${remote.error.message ?? ""}`.trim() : null,
          });

          if (updated.importReady && updated.outputPath && !updated.importedJobId) {
            await this.importDownload(updated);
          }
        }
        this.deps.bus.emit({ type: "quasarr.updated" });
      }
      return { downloads: listQuasarrDownloads(this.deps.db), downloaderConnected: this.downloaderConnected };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.deps.log.warn({ err }, "Quasarr poll failed");
      return { downloads: listQuasarrDownloads(this.deps.db), downloaderConnected: false, error: message };
    }
  }

  /** Looked for although the library has that movie or episode: it goes next to it, and the user picks the one to keep. */
  private isOtherVersion(dl: QuasarrDownloadRow): boolean {
    const title = dl.titleId ? getLibraryTitle(this.deps.db, dl.titleId) : undefined;
    if (!title) return false;
    const files = listLibraryFiles(this.deps.db, title.id);
    if (title.kind === "movie") return files.length > 0;
    const { season, episode } = dl;
    if (season === null || episode === null) return false;
    return files.some((f) => episodesOf(f).includes(episodeKey(season, episode)));
  }

  /** Stage 4: starts an import job for `output_path` with the searched title/episode as a hint. */
  async importDownload(dl: QuasarrDownloadRow): Promise<number | undefined> {
    if (!dl.outputPath || dl.importedJobId || this.importing.has(dl.id)) return dl.importedJobId ?? undefined;
    this.importing.add(dl.id);
    try {
      const fresh = getQuasarrDownload(this.deps.db, dl.id);
      if (fresh?.importedJobId) return fresh.importedJobId;

      const settings = getSettings(this.deps.db);
      const mapped = this.mapOutputPath(dl.outputPath);

      if (!(await insideRoots(mapped, allowedRoots(settings)))) {
        upsertQuasarrDownload(this.deps.db, {
          ...dl,
          error: `Path is outside configured folders: ${mapped}`,
        });
        return undefined;
      }

      if (!(await fs.stat(mapped).catch(() => undefined))) {
        return undefined;
      }

      const targets = resolveTargets(settings);
      if (!targets.movie && !targets.series) {
        upsertQuasarrDownload(this.deps.db, {
          ...dl,
          error: "No movie or series target folder configured",
        });
        return undefined;
      }

      // Whether it is a wish is asked of the row: a poll's copy may be older than the click. It holds although the
      // library may have dropped the title meanwhile
      const wished = fresh?.wish;
      const libTitle = dl.titleId ? getLibraryTitle(this.deps.db, dl.titleId) : undefined;
      const title = libTitle ?? wished ?? fresh?.expected ?? undefined;
      const hint = title ? downloadHint(dl, title) : undefined;

      const wish = wished ? { downloadId: dl.id } : undefined;
      const config = {
        ...automaticConfig(settings, undefined, { targets, autoThreshold: wish ? null : 0.9, media: "video", unpack: true }),
        ...(wish ? { wish } : {}),
        quasarrDownloadId: dl.id,
        ...(hint ? { hint } : {}),
        // Nothing of a wish takes another file's place without the comparison, whatever the settings say
        ...(wish ? { conflictPolicy: "skip" as const } : this.isOtherVersion(dl) ? { conflictPolicy: "suffix" as const } : {}),
      };

      const job = await this.deps.jobs.create({
        paths: [mapped],
        kind: "quasarr",
        config,
      });
      markQuasarrDownloadImported(this.deps.db, dl.id, job.id);
      this.deps.log.info({ downloadId: dl.id, jobId: job.id, path: mapped }, "Quasarr download queued for import");
      this.deps.bus.emit({ type: "quasarr.updated" });
      return job.id;
    } finally {
      this.importing.delete(dl.id);
    }
  }

  /** Retries a failed Quasarr download via `POST /api/v1/downloads/{id}/retry`. */
  async retry(id: string): Promise<QuasarrDownloadRow> {
    const existing = getQuasarrDownload(this.deps.db, id);
    if (!existing) throw new Error("Download not found");
    const dl = await this.client().retryDownload(id);
    const updated = upsertQuasarrDownload(this.deps.db, {
      id: existing.id,
      releaseId: existing.releaseId,
      title: dl.title || existing.title,
      category: dl.category || existing.category,
      titleId: existing.titleId,
      season: existing.season,
      episode: existing.episode,
      state: dl.state,
      stage: dl.stage ?? null,
      progressPercent: dl.progress?.percent ?? null,
      interactionUrl: dl.interaction?.url ?? null,
      outputPath: dl.output_path ?? existing.outputPath,
      importReady: Boolean(dl.import_ready),
      importedJobId: null,
      error: dl.error ? `${dl.error.code ?? "error"}: ${dl.error.message ?? ""}`.trim() : null,
    });
    this.lastEtag = undefined;
    this.deps.bus.emit({ type: "quasarr.updated" });
    return updated;
  }

  /** Called when a `quasarr` job completes: applies `afterImport` setting (`keep` | `remove` | `delete`). */
  async onJobCompleted(quasarrDownloadId: string): Promise<void> {
    const cfg = this.config();
    if (!cfg) return;
    const mode = cfg.afterImport ?? "keep";
    if (mode === "keep") return;
    try {
      await this.client(cfg).deleteDownload(quasarrDownloadId, mode === "delete");
      this.deps.log.info({ downloadId: quasarrDownloadId, mode }, "Cleaned up finished Quasarr entry");
    } catch (err) {
      this.deps.log.warn({ err, downloadId: quasarrDownloadId }, "Could not clean up Quasarr entry");
    }
  }

  async removeTracked(id: string, alsoDeleteInQuasarr = false, deleteData = false): Promise<void> {
    const row = getQuasarrDownload(this.deps.db, id);
    if (!row) return;
    if (alsoDeleteInQuasarr && this.isConfigured()) {
      await this.client()
        .deleteDownload(id, deleteData)
        .catch((err) => {
          this.deps.log.warn({ err, id }, "Quasarr remote delete failed");
        });
    }
    // A wish is remembered: a later report of its files must not file them like an ordinary download
    if (row.wish) unlistQuasarrWish(this.deps.db, id);
    else deleteQuasarrDownloadRow(this.deps.db, id);
    this.lastEtag = undefined;
    this.deps.bus.emit({ type: "quasarr.updated" });
  }

  getStatus(): QuasarrPollStatus {
    return {
      downloads: listQuasarrDownloads(this.deps.db),
      downloaderConnected: this.downloaderConnected,
    };
  }
}
