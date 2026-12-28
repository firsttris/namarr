import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type DownloadStep,
  exists,
  missingLanguages,
  msg,
  type OperationRecord,
  recoverDownload,
  resolveInRoots,
  type Shift,
  saveDownload,
  undoOperation,
} from "@namarr/core";
import {
  allowedRoots,
  dropWishes,
  dueWishes,
  getItem,
  getJob,
  getSettings,
  holdWishes,
  isReplaced,
  itemsIn,
  type JobItem,
  jobsOfItems,
  jobWishes,
  MAX_PAUSE_MS,
  movedOn,
  operationsOfItem,
  releaseStale,
  releaseWishes,
  type SeriesProvider,
  type SubtitleSettings,
  savingWishes,
  setSubtitlePause,
  subtitlePause,
  targetsOf,
  updateWishes,
  type WishChange,
  wishSubtitles,
} from "@namarr/db";
import {
  movieHash,
  type OpenSubtitles,
  ranked,
  type Subtitle,
  type SubtitleDownload,
  type SubtitleError,
  type SubtitleTitle,
} from "@namarr/providers";
import { localizeIn } from "~/lib/i18n";
import { isVideo, type JobServiceDeps, recordOperation } from "./job-common.server.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Subtitles of a new release appear within days: looked for again after so many, then only when the user asks. */
const AGAIN_DAYS = [1, 3, 7];
/** How many subtitles are downloaded until one is usable. */
const CANDIDATES = 3;
/** How often a refusal that may pass is asked about again, once an hour. */
const REFUSALS = 3;
const MAX_NAME_BYTES = 255;

type Client = Pick<OpenSubtitles, "byHash" | "byId" | "download" | "check">;

export type SubtitleDeps = Pick<JobServiceDeps, "db" | "bus" | "log" | "probe" | "provider"> & {
  client: (access: SubtitleSettings) => Client;
  /** Runs `work` when nothing else changes files (`JobService.inFileQueue`). */
  inFileQueue: <T>(work: () => Promise<T>) => Promise<T>;
  /** Tells the media servers about new files. */
  refresh: () => Promise<void>;
  /** A downloaded subtitle with corrected times, only when that is sure; see the setting `adjust`. */
  adjust?: (video: string, data: Uint8Array, language: string) => Promise<{ bytes: Uint8Array; shift: Shift } | undefined>;
  /** A subtitle now lies next to the video of this job item. */
  saved?: (jobItemId: number) => void;
  now?: () => number;
};

const isComplete = (s: SubtitleSettings) => Boolean(s.apiKey && s.user && s.password);
export const isOn = (s: SubtitleSettings) => s.enabled && s.languages.length > 0 && isComplete(s);

/** Signs in with the access as entered. */
export async function testSubtitles(
  client: Client,
  access: SubtitleSettings,
): Promise<{ ok: true; downloads?: number } | { ok: false; reason: string }> {
  if (!isComplete(access)) return { ok: false, reason: msg("subtitles_error_access") };
  try {
    return { ok: true, ...(await client.check()) };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/** The source gives nothing now, to any file. */
class Paused extends Error {}

type SourceError = Error & Partial<Pick<SubtitleError, "scope" | "retryAt" | "passing">>;

const suffixOf = (language: string, hearingImpaired: boolean) => `.${language}${hearingImpaired ? ".sdh" : ""}.srt`;

/** The best subtitle that can be had: those for exactly this file, then those of the title. */
async function firstUsable(
  source: Client,
  language: string,
  exact: Subtitle[],
  title?: SubtitleTitle,
): Promise<(SubtitleDownload & { found: Subtitle }) | undefined> {
  const tried = new Set<number>();
  let broken: unknown;
  for (const find of [async () => exact, async () => (title ? source.byId(title, language) : [])]) {
    if (tried.size >= CANDIDATES) break;
    for (const found of ranked(await find(), language)) {
      if (tried.size >= CANDIDATES) break;
      if (tried.has(found.fileId)) continue;
      tried.add(found.fileId);
      try {
        return { found, ...(await source.download(found.fileId)) };
      } catch (e) {
        const { scope, passing } = e as SourceError;
        if (scope !== "file" || passing) throw e;
        broken = e;
      }
    }
  }
  if (broken) throw broken;
  return undefined;
}

/**
 * Fetches missing subtitles for renamed videos, one after another. What is still wanted is a list in the database, so
 * that it goes on after a limit or a restart; nothing here can make a rename fail.
 */
export class SubtitleService {
  private running?: Promise<void>;
  private again = false;
  /** Files the media servers have not heard of yet. */
  private fetched = 0;
  /** Downloads in a row whose link did not work, and refusals in a row that may pass. */
  private broken = 0;
  private refusals = 0;
  /** Whose titles got no answer since the last one that did. */
  private readonly unanswered = new Set<number>();

  constructor(private readonly deps: SubtitleDeps) {}

  private now = () => new Date((this.deps.now ?? Date.now)());

  /** Videos were renamed: looks for their subtitles in the background. */
  want(itemIds: number[]): void {
    const { subtitles } = getSettings(this.deps.db);
    if (!isOn(subtitles)) return;
    const videos = targetsOf(this.deps.db, itemIds).flatMap((i) => (i.file && isVideo(i.file) ? [i.id] : []));
    if (!videos.length) return;
    wishSubtitles(this.deps.db, videos, subtitles.languages, this.now());
    void this.run();
  }

  /** The user asks for a job once more. A limit of the source still counts. */
  lookAgain(jobId: number): void {
    const { db } = this.deps;
    if (!isOn(getSettings(db).subtitles)) throw new Error(msg("subtitles_error_off"));
    this.refusals = 0;
    if (subtitlePause(db, this.now())?.state !== "limit") setSubtitlePause(db, undefined);
    releaseWishes(db, { limits: false }, this.now());
    this.want([...itemsIn(db, jobId, "done")]);
  }

  /** Another key or account: neither the refusal nor the limit of the old one counts. */
  accessChanged(): void {
    this.refusals = 0;
    setSubtitlePause(this.deps.db, undefined);
    releaseWishes(this.deps.db, { limits: true }, this.now());
    void this.run();
  }

  /** What a job's files still lack, for its page. */
  open(jobId: number) {
    return {
      on: isOn(getSettings(this.deps.db).subtitles),
      wishes: jobWishes(this.deps.db, jobId).map(({ wish: { jobItemId: itemId, language, state, reason, nextAt }, file }) => ({
        itemId,
        language,
        state,
        reason,
        nextAt,
        file: path.basename(file ?? ""),
      })),
    };
  }

  /** Waits for the current look (tests). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  /** Looks for everything that is due. Never rejects. */
  run(): Promise<void> {
    this.again = true;
    this.running ??= this.work()
      .catch((err) => this.deps.log.error({ err }, "Subtitles could not be fetched"))
      .finally(() => {
        this.running = undefined;
        // Asked for in the very last moment
        if (this.again) return this.run();
      });
    return this.running;
  }

  private async work() {
    while (this.again) {
      this.again = false;
      await this.settle();
      releaseStale(this.deps.db, this.now());
      for (;;) {
        const settings = getSettings(this.deps.db);
        const due = isOn(settings.subtitles) ? dueWishes(this.deps.db, this.now()) : [];
        if (!due.length) break;
        const pause = subtitlePause(this.deps.db, this.now());
        if (pause) {
          this.hold({ ...pause, nextAt: pause.nextAt === null ? null : new Date(pause.nextAt) });
          break;
        }
        const itemId = due[0]!.jobItemId;
        try {
          await this.fetchFor(
            itemId,
            due.map((w) => w.language),
            due[0]!.tries,
          );
        } catch (e) {
          if (!(e instanceof Paused)) throw e;
        }
        this.changed([itemId]);
      }
      if (!this.fetched) continue;
      this.fetched = 0;
      await this.deps.refresh();
    }
  }

  /** The video of an item where it is now; undefined when its rename was undone or a later run replaced it. */
  private current(itemId: number): { item: JobItem; file: string } | undefined {
    const { db } = this.deps;
    const item = getItem(db, itemId);
    const op = operationsOfItem(db, itemId).findLast((o) => o.toPath === item?.targetPath);
    if (!item || !op) return undefined;
    const { path: file, last } = movedOn(db, op.toPath, op.id);
    return isReplaced(db, file, (last ?? op).id) ? undefined : { item, file };
  }

  /** One video. Whatever happens, none of its languages is due afterwards. */
  private async fetchFor(itemId: number, languages: string[], tries: number): Promise<void> {
    const { db, probe, client } = this.deps;
    const { subtitles } = getSettings(db);
    const wanted = languages.filter((l) => subtitles.languages.includes(l));
    const video = this.current(itemId);
    if (!video || !wanted.length) {
      dropWishes(db, itemId, languages);
      return;
    }
    const { file, item } = video;
    const later = {
      tries: tries + 1,
      nextAt: tries < AGAIN_DAYS.length ? new Date(this.now().getTime() + AGAIN_DAYS[tries]! * DAY) : null,
    };
    const gone = { state: "failed", reason: msg("subtitles_fileGone"), ...later } as const;
    let open = languages;
    try {
      const names = await fs.readdir(path.dirname(file)).catch(() => [] as string[]);
      if (!names.includes(path.basename(file))) {
        // Deleted, or its drive is not there
        updateWishes(db, itemId, open, gone);
        return;
      }
      const missing = missingLanguages(path.basename(file), names, (await probe?.(file))?.subtitles ?? [], wanted);
      dropWishes(
        db,
        itemId,
        languages.filter((l) => !missing.includes(l)),
      );
      open = missing;
      if (!missing.length) return;
      // Before a download is spent on it
      await resolveInRoots(file, allowedRoots(getSettings(db)));
      await fs.access(path.dirname(file), fs.constants.W_OK);
      if (missing.some((l) => Buffer.byteLength(path.parse(file).name + suffixOf(l, true)) > MAX_NAME_BYTES)) {
        updateWishes(db, itemId, open, { state: "failed", reason: msg("subtitles_nameTooLong"), nextAt: null });
        return;
      }
      const source = client(subtitles);
      const { known, search, whole } = await this.titleOf(item);
      const hash = await movieHash(file);
      const exact = hash ? await source.byHash(hash, missing, known) : [];
      for (const language of missing) {
        try {
          const got = await firstUsable(source, language, exact, search ? known : undefined);
          this.unanswered.clear();
          if (!got) {
            const reason = !whole ? msg("subtitles_onlyExact") : search || hash ? msg("subtitles_none") : msg("subtitles_noTitle");
            updateWishes(db, itemId, [language], { state: "missing", reason, ...later });
          } else {
            this.broken = 0;
            const { found, bytes, remaining, resetAt } = got;
            const fixed = subtitles.adjust ? await this.corrected(itemId, file, bytes, language) : undefined;
            const saved = await this.save(itemId, language, found, fixed?.bytes ?? bytes, fixed?.shift);
            if (saved === "saved") this.fetched++;
            if (saved === "gone") updateWishes(db, itemId, [language], gone);
            else dropWishes(db, itemId, [language]);
            if (remaining !== undefined && remaining <= 0) {
              this.pause("limit", msg("providers_opensubtitles_quota"), resetAt);
              throw new Paused();
            }
          }
        } catch (e) {
          const { message, scope, passing } = e as SourceError;
          if (scope !== "file") throw e;
          this.unanswered.clear();
          this.logFailure(itemId, message);
          updateWishes(db, itemId, [language], { state: "failed", reason: message, ...(passing ? later : { nextAt: null }) });
          // Two in a row: more likely the service than the subtitles, and every one costs a download
          if (passing && ++this.broken > 1) {
            this.pause("service", message);
            throw new Paused();
          }
        }
        open = open.filter((l) => l !== language);
      }
      this.refusals = 0;
    } catch (e) {
      if (e instanceof Paused) throw e;
      const { message, name, scope, retryAt, passing } = e as SourceError;
      // Without a scope: a source that cannot be reached, or the file system
      const about = scope ?? (name === "ProviderError" ? "service" : "file");
      this.logFailure(itemId, message);
      if (about === "file") {
        updateWishes(db, itemId, open, { state: "failed", reason: message, nextAt: null });
        return;
      }
      // Perhaps only this title gets no answer: after its first time the others need not wait. With a second title it
      // is the service, and no title loses a try for that
      const alone = about === "service" && this.unanswered.add(itemId).size === 1;
      if (alone && tries > 0) {
        updateWishes(db, itemId, open, { state: "failed", reason: message, ...later });
        return;
      }
      const next = this.pause(about, message, retryAt, passing);
      // Behind all others
      if (about === "service") updateWishes(db, itemId, open, { nextAt: next, ...(alone ? { tries: 1 } : {}) });
      throw new Paused();
    }
  }

  /** Never a reason not to keep the download. */
  private async corrected(itemId: number, file: string, bytes: Uint8Array, language: string) {
    try {
      return await this.deps.adjust?.(file, bytes, language);
    } catch (e) {
      this.deps.log.error({ reason: localizeIn((e as Error).message, "en"), itemId }, "Subtitle times could not be checked");
      return undefined;
    }
  }

  private logFailure(itemId: number, message: string) {
    this.deps.log.error({ reason: localizeIn(message, "en"), itemId }, "Subtitles could not be fetched");
  }

  /** Next to the video, wherever it is by now, unless somebody else put one there or its rename was undone. */
  private save(
    itemId: number,
    language: string,
    found: Subtitle,
    bytes: Uint8Array,
    shift?: Shift,
  ): Promise<"saved" | "gone" | "not needed"> {
    return this.deps.inFileQueue(async () => {
      const { db } = this.deps;
      const video = this.current(itemId);
      if (!video) return "not needed";
      if (!(await exists(video.file))) return "gone";
      const { dir, name } = path.parse(video.file);
      const to = await resolveInRoots(path.join(dir, name + suffixOf(language, found.hearingImpaired)), allowedRoots(getSettings(db)));
      const note = (saving: DownloadStep) => updateWishes(db, itemId, [language], { saving: { ...saving, ...(shift ? { shift } : {}) } });
      const result = await saveDownload(`opensubtitles.com/${found.fileId}`, to, bytes, note);
      if (result.status === "failed") throw new Error(result.error);
      if (result.status !== "done") return "not needed";
      try {
        this.record(video.item, language, { ...result.record, ...(shift ? { shift } : {}) });
      } catch (e) {
        // Nothing lies in the library that the history does not know
        await undoOperation(result.record);
        throw e;
      }
      return "saved";
    });
  }

  private record(item: JobItem, language: string, record: OperationRecord) {
    this.deps.db.transaction(() => {
      recordOperation(this.deps, item.jobId, item.id, record);
      dropWishes(this.deps.db, item.id, [language]);
    });
    this.deps.saved?.(item.id);
  }

  /** A crash right after a file was written: the history gets it now, or it goes when its video went back meanwhile. */
  private async settle(): Promise<void> {
    const { db, log, inFileQueue } = this.deps;
    if (!savingWishes(db).length) return;
    await inFileQueue(async () => {
      for (const { jobItemId, language, saving } of savingWishes(db)) {
        try {
          // Its drive is not there yet
          if (!saving || !(await exists(path.dirname(saving.to)))) continue;
          const record = await recoverDownload(saving);
          const video = this.current(jobItemId);
          if (record && video) this.record(video.item, language, record);
          else {
            if (record) await undoOperation(record);
            updateWishes(db, jobItemId, [language], { saving: null });
          }
        } catch (err) {
          log.error({ err }, "Subtitle of the last run could not be added to the history");
        }
      }
    });
  }

  /**
   * What is known about the title, and whether that is enough to search with it. Never a guess by name: an episode's
   * number means the same there only when it comes from the source of the ID (AniDB, for one, counts every season on its
   * own, and TheTVDB sorts some shows differently than TMDB). A part, an extra or another edition runs differently than
   * what the ID names (`whole`).
   */
  private async titleOf(item: JobItem): Promise<{ known: SubtitleTitle; search: boolean; whole: boolean }> {
    const { best: match, episodes = [] } = item.matchJson ?? {};
    const { part, extra, edition } = item.parsedJson ?? {};
    const whole = part === undefined && !extra && !edition;
    if (!match || match.kind === "album" || match.provider === "anidb") return { known: {}, search: false, whole };
    const config = getJob(this.deps.db, item.jobId)?.config;
    let { tmdb, imdb } = match.ids ?? {};
    if (match.provider === "tmdb") tmdb = match.id;
    if (match.kind === "series") {
      const [first, ...more] = episodes;
      if (match.provider !== "tmdb" || !first || more.length || (config?.order ?? "aired") !== "aired")
        return { known: { tmdb, imdb, series: true }, search: false, whole };
      return { known: { tmdb, imdb, season: first.season, episode: first.episode }, search: whole, whole };
    }
    if (!tmdb && !imdb && !match.detailsLoaded) {
      const settings = getSettings(this.deps.db);
      const name = match.provider as SeriesProvider;
      const provider = this.deps.provider(settings, { series: name, movies: name });
      const details = await provider
        ?.details(match.kind, match.id, { language: config?.language ?? settings.language })
        .catch(() => undefined);
      ({ tmdb, imdb } = details?.ids ?? {});
    }
    return { known: { tmdb, imdb }, search: whole && Boolean(tmdb || imdb), whole };
  }

  /** Nothing more from the source for now: everything that is due waits. Returns until when; null: until the user acts. */
  private pause(scope: "limit" | "access" | "service", reason: string, retryAt?: number, passing = false): Date | null {
    const now = this.now().getTime();
    // A time that is over or missing must not start a loop, one in a year not stop everything
    const next = retryAt && retryAt > now ? Math.min(retryAt, now + MAX_PAUSE_MS) : now + HOUR;
    const stop = scope === "access" && (!passing || ++this.refusals > REFUSALS);
    // The others a moment earlier than whoever caused it, see fetchFor
    const nextAt = stop ? null : new Date(scope === "service" ? next - 1 : next);
    const state = scope === "limit" ? "limit" : "waiting";
    setSubtitlePause(this.deps.db, { state, reason, nextAt: nextAt?.getTime() ?? null });
    this.hold({ state, reason, nextAt });
    return stop ? null : new Date(next);
  }

  private hold({ state, reason, nextAt }: Pick<WishChange, "state" | "reason" | "nextAt">) {
    this.changed(holdWishes(this.deps.db, { state, reason, nextAt }, this.now()));
  }

  private changed(itemIds: number[]) {
    for (const [jobId, ids] of jobsOfItems(this.deps.db, itemIds)) this.deps.bus.emit({ type: "item.updated", jobId, itemIds: ids });
  }
}
