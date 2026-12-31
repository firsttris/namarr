import * as fs from "node:fs";
import * as path from "node:path";
import { hasFfprobe, type MetadataProvider, probeFrames, prober, probeVerdict, Unpacker } from "@namarr/core";
import {
  createUser,
  type Db,
  dailyBackup,
  failInterruptedJobs,
  getItem,
  getLibraryFileByJobItem,
  getSettings,
  getUser,
  type InterruptedJob,
  migrateProfiles,
  openDatabase,
  pruneJobs,
  SqliteProviderCache,
  setSettings,
} from "@namarr/db";
import type { ProviderCache } from "@namarr/providers";
import { AcoustId, type AcoustIdOptions, CoverArtProvider, demoAcoustId, demoCoverArt } from "@namarr/providers";
import { createSetupCode } from "@speicherstadt/auth-security/setup-code";
import pino from "pino";
import { APP_VERSION } from "~/lib/version";
import { setupGuard } from "./auth.server.ts";
import { ChecksumService } from "./checksums.server.ts";
import { CleanupService } from "./cleanup.server.ts";
import { ContentCheckService } from "./content-check.server.ts";
import { ConvertService } from "./convert.server.ts";
import { type Env, readEnv } from "./env.server.ts";
import { EventBus } from "./events.server.ts";
import { FilmInfo } from "./film-info.server.ts";
import { ImdbRatings } from "./imdb.server.ts";
import { IntroService } from "./intro.server.ts";
import { IntroDb } from "./introdb.server.ts";
import { JobService } from "./jobs.server.ts";
import { LibraryService } from "./library.server.ts";
import { LibraryInspector } from "./library-health.server.ts";
import { MusicLibrary } from "./music-library.server.ts";
import { NfoService, settleNfo } from "./nfo.server.ts";
import { afterDamage, afterUndo, errorCode } from "./notify.server.ts";
import { OmdbRatings } from "./omdb.server.ts";
import { pageCacheDropper } from "./pagecache.server.ts";
import { PlayLinks } from "./play-links.server.ts";
import { type ProviderChoice, providerFactory, type SubtitleSource, subtitleSource } from "./providers.server.ts";
import { QuasarrService } from "./quasarr.server.ts";
import { SampleService } from "./sample.server.ts";
import { SubsyncService } from "./subsync.server.ts";
import { SubtitleService } from "./subtitles.server.ts";
import { ThemeDownloads } from "./theme-download.server.ts";
import { TitleChecks } from "./title-check.server.ts";
import { TracksService } from "./tracks.server.ts";
import { Transcoder } from "./transcode.server.ts";
import { UpgradeService } from "./upgrade.server.ts";
import { WatchService } from "./watch.server.ts";
import { WatchedService } from "./watched.server.ts";

export type Runtime = {
  env: Env;
  db: Db;
  /** What the setup asks for while there is no account (`announceSetupCode`). */
  setupCode?: string;
  bus: EventBus;
  /** Answers of the metadata sources. */
  cache: ProviderCache;
  jobs: JobService;
  library: LibraryService;
  /** The albums of the music folders. */
  music: MusicLibrary;
  titleChecks: TitleChecks;
  content: ContentCheckService;
  /** Info files (`.nfo`) for episodes. */
  nfo: NfoService;
  /** Finding the opening of a season. */
  intro: IntroService;
  /** IntroDB's times of intros and credits, when turned on. */
  introdb: IntroDb;
  /** Trying out what converting a video would do. */
  samples: SampleService;
  /** The queue of videos to convert. */
  convert: ConvertService;
  inspector: LibraryInspector;
  quasarr: QuasarrService;
  upgrade: UpgradeService;
  watch: WatchService;
  subtitles: SubtitleService;
  tracks: TracksService;
  subsync: SubsyncService;
  watched: WatchedService;
  cleanup: CleanupService;
  omdb: OmdbRatings;
  /** Fetches missing theme songs, when turned on. */
  themes: ThemeDownloads;
  subtitleSource: SubtitleSource;
  acoustId: (access: Pick<AcoustIdOptions, "apiKey" | "userKey" | "signal">) => AcoustId;
  unpacker: Unpacker;
  /** Running audio conversions of the video preview. */
  transcoder: Transcoder;
  /** Secret links with which external players fetch a library file. */
  links: PlayLinks;
  /** Notices files that change on their own. */
  checksums: ChecksumService;
  /** The metadata provider for the current settings; `series` picks another series source. */
  provider: (choice?: ProviderChoice) => MetadataProvider | undefined;
  log: pino.Logger;
  startedAt: Date;
  /** Lists of actions the user was asked about and may now take back, by the key the question carries. */
  preparedUndos: Map<string, { ids: number[]; along: number[] }>;
};

/** A preview of the workbench nobody ran goes after this time. */
const PREVIEW_DAYS = 60;

const KEY = Symbol.for("namarr.runtime");
type Holder = { [KEY]?: Runtime };

/**
 * The single long-lived process state. Created once per process, on first use: the Bun server
 * entry touches it at boot, dev mode on the first request. Migrations run here, then the job
 * worker and the watch folders start, exactly once (also across Vite HMR reloads).
 */
/**
 * First start only (no folders yet): the folders given in NAMARR_ROOTS, as far as they exist. A
 * mount that is not there would only be a folder that cannot be saved; it is logged instead.
 */
export function seedFolders(db: Db, roots: string[], log: { warn: (obj: object, msg: string) => void }): void {
  if (getSettings(db).folders.length || !roots.length) return;
  const existing = roots.filter((p) => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory());
  const missing = roots.filter((p) => !existing.includes(p));
  if (missing.length) log.warn({ missing }, "NAMARR_ROOTS: folders not found, not taken over");
  if (existing.length) setSettings(db, { folders: existing.map((p) => ({ path: p, name: path.basename(p) || p, kind: "folder" })) });
}

/**
 * The account from NAMARR_USER/NAMARR_PASSWORD, made once while there is none (later changes of the
 * variables do nothing: the password is changed under Settings).
 */
export function ensureInitialUser(db: Db, env: Pick<Env, "initialUser">, log: { info: (obj: object, msg: string) => void }): void {
  if (!env.initialUser || getUser(db)) return;
  const { name, password } = env.initialUser;
  if (createUser(db, name, Bun.password.hashSync(password, { algorithm: "argon2id" })))
    log.info({ user: name }, "Account created from NAMARR_USER/NAMARR_PASSWORD");
}

/** The code in a frame, to stand out in the log. In German too: in a NAS's web interface the log is all there is to see. */
function setupCodeNotice(code: string): string {
  const line = "=".repeat(60);
  return `
${line}

   namarr setup code:  ${code}
   Einrichtungscode:   ${code}

   Type it into the setup page in your browser.
   New at every start until there is an account.

${line}
`;
}

/**
 * At the start, while there is no account and neither a token nor a proxy guards the setup: a new
 * code, written to the log. Not through the logger: it has to show at every log level, as a block.
 */
export function announceSetupCode(
  db: Db,
  env: Pick<Env, "token" | "authHeader">,
  write: (text: string) => void = (text) => process.stdout.write(text),
): string | undefined {
  if (getUser(db) || setupGuard(env) !== "code") return undefined;
  const code = createSetupCode();
  write(setupCodeNotice(code));
  return code;
}

const RETRY_FIRST_MS = 60_000;
const RETRY_MIN_MS = 5 * 60_000;
const RETRY_MAX_MS = 60 * 60_000;

/** Files whose metadata source did not answer: again after 5 minutes, then at growing intervals up to an hour. */
function retryLoop(jobs: JobService, log: pino.Logger, delay = RETRY_FIRST_MS, next = RETRY_MIN_MS) {
  setTimeout(async () => {
    const waiting = await jobs.retryUnavailable().catch((err) => {
      log.error({ err }, "Retry of the metadata source failed");
      return 0;
    });
    retryLoop(jobs, log, next, waiting ? Math.min(next * 2, RETRY_MAX_MS) : RETRY_MIN_MS);
  }, delay).unref();
}

const SUBTITLES_EVERY_MS = 5 * 60_000;
const QUASARR_POLL_MS = 30_000;
const LIBRARY_RESCAN_CHECK_MS = 30 * 60_000;
const INSPECT_FIRST_MS = 60_000;
const CHECKSUMS_EVERY_MS = 60_000;
const EPISODES_REFRESH_MS = 6 * 3600_000;
const THEMES_EVERY_MS = 15 * 60_000;

/** Interrupted jobs whose drive is not there yet: again every half minute. Some find that out only later. */
function resumeLoop(jobs: JobService, log: pino.Logger, waiting: InterruptedJob[]) {
  setTimeout(() => {
    void jobs
      .resume(waiting)
      .then((still) => resumeLoop(jobs, log, still))
      .catch((err) => log.error({ err }, "Interrupted jobs could not continue"));
  }, 30_000).unref();
}

export function runtime(): Runtime {
  const holder = globalThis as Holder;
  if (holder[KEY]) return holder[KEY];

  const env = readEnv();
  const log = pino({ level: env.logLevel, base: undefined });
  fs.mkdirSync(env.configDir, { recursive: true });
  const dbFile = path.join(env.configDir, "namarr.sqlite");
  const db = openDatabase(dbFile, {
    onBackupError: (err) => log.error({ err }, "The database could not be copied before the update"),
  });
  const interrupted = failInterruptedJobs(db);
  if (interrupted.length) log.warn({ interrupted: interrupted.length }, "Jobs interrupted by the last stop");

  for (const warning of env.warnings) log.warn(warning);
  seedFolders(db, env.roots, log);
  ensureInitialUser(db, env, log);
  const { skippedRules } = migrateProfiles(db);
  if (skippedRules.length) log.warn({ profiles: skippedRules }, "Profiles with rules: rules not taken over (set them up in the workbench)");

  const bus = new EventBus();
  const cache = new SqliteProviderCache(db);
  // One client per source and key, so rate limits hold across jobs and manual searches.
  const provider = providerFactory(cache, env.demo);
  const unpacker = new Unpacker(env.sevenZip ? [env.sevenZip] : undefined);
  const probe = prober(env.ffprobe);
  const source = subtitleSource(env.demo);
  const acoustId: Runtime["acoustId"] = (access) =>
    new AcoustId({ ...access, fpcalc: env.fpcalc, version: APP_VERSION, ...(env.demo ? { fetch: demoAcoustId } : {}) });
  let library!: LibraryService;
  let quasarr!: QuasarrService;
  let tracks!: TracksService;
  const jobs = new JobService({
    db,
    mapQuasarrPath: (file) => quasarr?.mapOutputPath(file) ?? file,
    bus,
    provider,
    log,
    probe,
    identify: source,
    acoustId,
    // The demo asks nobody
    coverArt: env.demo ? demoCoverArt : new CoverArtProvider({ version: APP_VERSION }),
    unpacker,
    renamed: (ids) => {
      subtitles.want(ids);
      music.touched(
        ids.flatMap((id) => {
          const item = getItem(db, id);
          return item ? [item.sourcePath, ...(item.targetPath ? [item.targetPath] : [])] : [];
        }),
      );
      void library.syncRenamedItems(ids).catch((err) => log.error({ err }, "Library sync after rename failed"));
    },
    onCheckDone: (jobId) => {
      void library.syncFromCheckJob(jobId).catch((err) => log.error({ err }, "Library sync after check failed"));
    },
    onUndone: (ops) => {
      library.syncUndoneOperations(ops);
      music.touched(ops.flatMap((o) => [o.fromPath, o.toPath]));
    },
    onVersionsRestored: (files) => {
      void tracks.reread(files).catch((err) => log.error({ err }, "Library sync after undo failed"));
    },
    onQuasarrJobDone: (downloadId) => {
      void quasarr.onJobCompleted(downloadId);
    },
  });
  const inspector = new LibraryInspector({
    db,
    bus,
    provider: (choice) => provider(getSettings(db), choice),
    probe: (file) => probeVerdict(file, env.ffprobe),
    hasProbe: () => hasFfprobe(env.ffprobe),
    log,
  });
  const inspect = (titleIds?: number[]) =>
    void inspector.run(titleIds).catch((err) => log.error({ err }, "The library files could not be looked into"));
  library = new LibraryService({
    db,
    bus,
    jobs,
    provider: (choice) => provider(getSettings(db), choice),
    log,
    changed: () => {
      inspect();
      // New titles: what genres they have, and their theme songs
      void filmInfo.fillAll().then(() => {
        void introdb.refresh();
        return themes.run();
      });
    },
  });
  const music: MusicLibrary = new MusicLibrary({
    db,
    bus,
    log,
    provider: () => provider(getSettings(db), { media: "music" }),
    probe,
  });
  const content = new ContentCheckService({
    db,
    log,
    probe,
    identify: source,
    jobs,
    provider: (choice) => provider(getSettings(db), choice),
  });
  quasarr = new QuasarrService({
    db,
    bus,
    jobs,
    envPathMap: env.pathMap,
    log,
  });
  const subsync = new SubsyncService({
    db,
    bus,
    log,
    ffmpeg: env.ffmpeg,
    ffprobe: env.ffprobe,
    inFileQueue: (work) => jobs.inFileQueue(work),
    settleFirst: () => jobs.settleFirst(),
    // Made further down; asked only at run time
    tidy: () => tracks.tidy(),
    refresh: () => afterUndo(getSettings(db), (text, detail) => log.error(detail ? { detail } : {}, text)),
  });
  const upgrade = new UpgradeService({
    db,
    jobs,
    quasarr,
    probe: (file) => probeVerdict(file, env.ffprobe),
    frames: (file) => probeFrames(file, env.ffprobe),
  });
  const subtitles = new SubtitleService({
    db,
    bus,
    provider,
    log,
    probe,
    client: source,
    adjust: (video, data, language) => subsync.correct(video, data, language),
    inFileQueue: (work) => jobs.inFileQueue(work),
    saved: (jobItemId) => {
      const file = getLibraryFileByJobItem(db, jobItemId);
      if (file) inspect([file.titleId]);
    },
    added: (titleId) => inspect([titleId]),
    refresh: () => afterUndo(getSettings(db), (text, detail) => log.error(detail ? { detail } : {}, text)),
  });
  const intro = new IntroService({ db, log, ffmpeg: env.ffmpeg, ffprobe: env.ffprobe, tracks: () => tracks });
  tracks = new TracksService({
    db,
    bus,
    log,
    ffprobe: env.ffprobe,
    inFileQueue: (work) => jobs.inFileQueue(work),
    settleFirst: () => jobs.settleFirst(),
    changed: (titleIds) => inspect(titleIds),
    refresh: () => afterUndo(getSettings(db), (text, detail) => log.error(detail ? { detail } : {}, text)),
    chaptersChanged: (fileIds) => intro.reread(fileIds),
  });
  const nfo = new NfoService({
    db,
    log,
    provider: (choice) => provider(getSettings(db), choice),
    inFileQueue: (work) => jobs.inFileQueue(work),
    settleFirst: () => jobs.settleFirst(),
    refresh: () => afterUndo(getSettings(db), (text, detail) => log.error(detail ? { detail } : {}, text)),
  });
  // An info file the last stop came in the middle of
  void jobs.inFileQueue(() => settleNfo(db)).catch((err) => log.error({ err }, "Info files could not be looked at"));
  const watched = new WatchedService({
    db,
    bus,
    log,
    pathMap: env.pathMap,
    inFileQueue: (work) => jobs.inFileQueue(work),
    settleFirst: () => jobs.settleFirst(),
    refresh: () => afterUndo(getSettings(db), (text, detail) => log.error(detail ? { detail } : {}, text)),
  });
  const filmInfo = new FilmInfo({
    db,
    provider: (source, kind) => provider(getSettings(db), kind === "movie" ? { movies: source } : { series: source }),
    log,
    episodes: (titleId, failed) => library.refreshSeries(titleId, undefined, false, failed),
    learned: () => bus.emit({ type: "library.updated" }),
  });
  const themes: ThemeDownloads = new ThemeDownloads({
    db,
    log,
    tools: { ytdlp: env.ytdlp, ffmpeg: env.ffmpeg, qjs: env.qjs },
    work: path.join(env.configDir, "theme-downloads"),
    inFileQueue: (work) => jobs.inFileQueue(work),
    settleFirst: () => jobs.settleFirst(),
    // The demo asks nobody
    ...(env.demo ? { missing: async () => "ytdlp" as const } : {}),
  });
  const ratings = new ImdbRatings({ db, log, before: () => filmInfo.fill() });
  const omdb = new OmdbRatings({ db, log });
  // Series too: IntroDB is mostly about episodes
  const introdb = new IntroDb({ db, log, before: () => filmInfo.fillAll() });
  const cleanup = new CleanupService({ db, watched, ratings, omdb, info: filmInfo });
  const watch = new WatchService({
    db,
    bus,
    jobs,
    log,
    unpacker,
    mapQuasarrPath: (p) => quasarr.mapOutputPath(p),
  });
  const transcoder = new Transcoder(env.ffmpeg, log);
  // Made further down; asked only at run time
  let checksums!: ChecksumService;
  const convert: ConvertService = new ConvertService({
    db,
    bus,
    log,
    ffmpeg: env.ffmpeg,
    ffprobe: env.ffprobe,
    inFileQueue: (work) => jobs.inFileQueue(work),
    settleFirst: () => jobs.settleFirst(),
    changed: (titleIds) => inspect(titleIds),
    refresh: () => afterUndo(getSettings(db), (text, detail) => log.error(detail ? { detail } : {}, text)),
    busy: () => transcoder.active > 0 || samples.active || checksums.watched,
  });
  const samples = new SampleService({
    measured: (choice, size, pixels, seconds) => {
      // Next to a conversion it says little about this machine
      if (!convert.active) convert.measured(choice, size, pixels, seconds, "sample");
    },
    db,
    log,
    ffmpeg: env.ffmpeg,
    ffprobe: env.ffprobe,
    dir: path.join(env.configDir, "samples"),
  });
  checksums = new ChecksumService({
    db,
    bus,
    log,
    busy: () => (jobs.busy() ? "job" : transcoder.active || samples.active ? "video" : undefined),
    notify: (findings, stopped) =>
      afterDamage(getSettings(db), findings, (text, detail) => log.error(detail ? { detail } : {}, text), fetch, stopped),
    drop: pageCacheDropper(),
  });
  const setupCode = announceSetupCode(db, env);
  const rt: Runtime = {
    preparedUndos: new Map(),
    env,
    db,
    setupCode,
    bus,
    cache,
    jobs,
    library,
    music,
    titleChecks: new TitleChecks({
      db,
      bus,
      jobs,
      log,
      changed: (titleIds) => void inspector.run(titleIds).catch((err) => log.error({ err }, "The library files could not be looked into")),
      refreshSeries: (id) => library.refreshSeries(id),
    }),
    content,
    nfo,
    intro,
    introdb,
    samples,
    convert,
    inspector,
    quasarr,
    upgrade,
    watch,
    subtitles,
    tracks,
    subsync,
    watched,
    cleanup,
    omdb,
    themes,
    subtitleSource: source,
    acoustId,
    unpacker,
    transcoder,
    checksums,
    // A film in an external player makes the nightly file check wait, like one in the browser
    links: new PlayLinks(Date.now, () => checksums.playing()),
    provider: (choice) => provider(getSettings(db), choice),
    log,
    startedAt: new Date(),
  };
  holder[KEY] = rt;

  retryLoop(jobs, log);
  // Asks nobody unless something is due
  setInterval(() => void subtitles.run(), SUBTITLES_EVERY_MS).unref();
  setInterval(() => void quasarr.poll(), QUASARR_POLL_MS).unref();
  // Does nothing unless the check is on and its window open
  setInterval(() => void checksums.tick(), CHECKSUMS_EVERY_MS).unref();
  setInterval(() => {
    void library.runScheduledRescan();
    music.scheduledRescan();
  }, LIBRARY_RESCAN_CHECK_MS).unref();
  setInterval(() => void library.refreshDueSeries(), EPISODES_REFRESH_MS).unref();
  // A library from before an update, or files changed while namarr was off; not at once, a drive may still be mounting
  setTimeout(inspect, INSPECT_FIRST_MS).unref();
  // Genres of titles from before this was asked, and what is due again
  setTimeout(() => void filmInfo.fillAll(), INSPECT_FIRST_MS).unref();
  setInterval(() => void filmInfo.fillAll(), EPISODES_REFRESH_MS).unref();
  // Does nothing unless turned on; what a stop left of a download goes first
  fs.rmSync(path.join(env.configDir, "theme-downloads"), { recursive: true, force: true });
  setTimeout(() => void themes.run(), INSPECT_FIRST_MS).unref();
  setInterval(() => void themes.run(), THEMES_EVERY_MS).unref();
  // First the interrupted jobs, so that no watch folder takes the files of one that goes on. Not for long,
  // though: a drive that hangs must not keep the other folders from being watched.
  const resumed = jobs
    .resume(interrupted)
    .then((waiting) => resumeLoop(jobs, log, waiting))
    .catch((err) => log.error({ err }, "Interrupted jobs could not continue"));
  void Promise.race([resumed, new Promise((resolve) => setTimeout(resolve, 30_000).unref())])
    .then(() => watch.reload())
    .catch((err) => log.error({ err }, "Watch folders could not start"));
  const tidy = () => {
    cache.prune();
    // What a crash left of a new version of a video
    void tracks.recover().catch((err) => log.error({ err }, "Interrupted removal of tracks could not be tidied up"));
    void watched.recover().catch((err) => log.error({ err }, "Interrupted deletion could not be tidied up"));
    // Downloads only when turned on, and at most once a day
    void ratings.refresh();
    void introdb.refresh();
    // Only with critics' ratings on and a key; what the day's limit left over goes on here
    void cleanup.loadCritics().catch((err) => log.error({ reason: errorCode(err) }, "Critics' ratings could not be loaded"));
    try {
      const jobsDeleted = pruneJobs(db, new Date(Date.now() - PREVIEW_DAYS * 86_400_000));
      if (jobsDeleted) log.info({ jobs: jobsDeleted }, "Old previews and library checks deleted");
      const copy = env.demo ? undefined : dailyBackup(db.$client, dbFile);
      if (copy) log.info({ file: copy }, "Database copied");
    } catch (err) {
      log.error({ err }, "The database could not be copied or tidied up");
    }
    const days = getSettings(db).backupDays;
    if (!days) return;
    void jobs
      .deleteBackups({ olderThanDays: days })
      .then((r) => r.deleted && log.info(r, "Old backups deleted"))
      .catch((err) => log.error({ err }, "Backups could not be deleted"));
  };
  tidy();
  setInterval(tidy, 6 * 3600 * 1000).unref();
  // What a stop left half done, then the queue goes on
  void convert.start(INSPECT_FIRST_MS).catch((err) => log.error({ err }, "The conversions could not go on"));
  log.info({ configDir: env.configDir, demo: env.demo }, "namarr ready");
  return rt;
}
