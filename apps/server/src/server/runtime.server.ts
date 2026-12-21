import * as fs from "node:fs";
import * as path from "node:path";
import { type MetadataProvider, prober } from "@namarr/core";
import {
  createUser,
  type Db,
  failInterruptedJobs,
  getSettings,
  getUser,
  migrateProfiles,
  openDatabase,
  SqliteProviderCache,
  setSettings,
} from "@namarr/db";
import pino from "pino";
import { type Env, readEnv } from "./env.server.ts";
import { EventBus } from "./events.server.ts";
import { JobService } from "./jobs.server.ts";
import { type ProviderChoice, providerFactory } from "./providers.server.ts";
import { WatchService } from "./watch.server.ts";

export type Runtime = {
  env: Env;
  db: Db;
  bus: EventBus;
  jobs: JobService;
  watch: WatchService;
  /** The metadata provider for the current settings; `series` picks another series source. */
  provider: (choice?: ProviderChoice) => MetadataProvider | undefined;
  log: pino.Logger;
  startedAt: Date;
};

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

export function runtime(): Runtime {
  const holder = globalThis as Holder;
  if (holder[KEY]) return holder[KEY];

  const env = readEnv();
  const log = pino({ level: env.logLevel, base: undefined });
  fs.mkdirSync(env.configDir, { recursive: true });
  const db = openDatabase(path.join(env.configDir, "namarr.sqlite"));
  const interrupted = failInterruptedJobs(db);
  if (interrupted) log.warn({ interrupted }, "Interrupted jobs marked as failed");

  for (const warning of env.warnings) log.warn(warning);
  seedFolders(db, env.roots, log);
  ensureInitialUser(db, env, log);
  const { skippedRules } = migrateProfiles(db);
  if (skippedRules.length) log.warn({ profiles: skippedRules }, "Profiles with rules: rules not taken over (set them up in the workbench)");

  const bus = new EventBus();
  const cache = new SqliteProviderCache(db);
  // One client per source and key, so rate limits hold across jobs and manual searches.
  const provider = providerFactory(cache, env.demo);
  const jobs = new JobService({ db, bus, provider, log, probe: prober(env.ffprobe) });
  const watch = new WatchService({ db, bus, jobs, log });
  const rt: Runtime = { env, db, bus, jobs, watch, provider: (choice) => provider(getSettings(db), choice), log, startedAt: new Date() };
  holder[KEY] = rt;

  void watch.reload().catch((err) => log.error({ err }, "Watch folders could not start"));
  setInterval(() => cache.prune(), 6 * 3600 * 1000).unref();
  log.info({ configDir: env.configDir, demo: env.demo }, "namarr ready");
  return rt;
}
