/**
 * "Can go": films and seasons that were watched long ago, or never, according to the media servers, and deleting the
 * ones the user picks. Deleting moves the files aside like a replaced file (`*.namarr-bak-*`); they are deleted for
 * good where the backups are. Nothing is picked or deleted on its own, and nothing is written to the media servers.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { backupNameOf, exists, mapLimit, resolveInRoots } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import {
  addKeep,
  allowedRoots,
  type Db,
  dropOperation,
  getSettings,
  insertOperation,
  isBeingHandled,
  type LibraryFileRow,
  type LibraryKeepKey,
  type LibraryRestore,
  listKeeps,
  listLibraryFiles,
  listLibraryTitles,
  OPEN,
  openDeletes,
  removeKeep,
  removeLibraryFileByPath,
  setOperation,
  setSettings,
  titlesWithEpisodesAfter,
} from "@namarr/db";
import { type Category, isListed, type Unit, type WatchedMode } from "~/lib/watched";
import type { EventBus } from "./events.server.ts";
import { isThere } from "./job-recovery.server.ts";
import { type FetchLike, type MediaServer, readItems, readUsers, serverName } from "./media-state.server.ts";
import { filesOf, freedBytes, linked, signatureOf, type UnitFile } from "./watched-files.server.ts";
import { keepKey, type MatchInput, matchLibrary, type ServerData, type UnitFiles } from "./watched-match.server.ts";

/** How long the answers of the media servers are kept; deleting asks again in any case. */
const KEEP_STATE_MS = 5 * 60_000;
export const MAX_DELETE = 100;

export type WatchedOverview = {
  configured: boolean;
  users: { key: string; name: string; server: string; chosen: boolean }[];
  mode: WatchedMode;
  units: Unit[];
  unmatched: number;
  /** A Plex server is read: it knows no favourites and not whether a series has ended. */
  plex: boolean;
  at: number;
};

export type PreviewFile = { path: string; kind: UnitFile["kind"]; size: number; linked: boolean };
export type PreviewUnit = Pick<Unit, "key" | "title" | "year" | "season"> &
  ({ signature: string; files: PreviewFile[]; frees: number } | { refused: string });

export type DeleteResult = {
  key: string;
  title: string;
  season: number | null;
  status: "deleted" | "skipped" | "failed";
  reason?: string;
  frees?: number;
  operationIds?: number[];
};

type Deps = {
  db: Db;
  bus: EventBus;
  log: { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
  pathMap: [string, string][];
  inFileQueue: <T>(work: () => Promise<T>) => Promise<T>;
  settleFirst?: () => Promise<void>;
  /** Tells the media servers. */
  refresh: () => Promise<void>;
  fetch?: FetchLike;
  now?: () => number;
};

type State = { at: number; for: string; servers: MediaServer[]; data: ServerData[]; chosen: Set<string> };

export class WatchedService {
  private state?: State;
  private loading?: { for: string; state: Promise<State> };

  constructor(private readonly deps: Deps) {}

  private now() {
    return (this.deps.now ?? Date.now)();
  }

  /** What the media servers say, asked again when older than a few minutes, the settings changed, or `fresh`. */
  private async read(fresh: boolean): Promise<State> {
    const settings = getSettings(this.deps.db);
    const signature = JSON.stringify([settings.libraryRefresh, settings.watched?.users ?? null]);
    if (!fresh && this.state?.for === signature && this.now() - this.state.at < KEEP_STATE_MS) return this.state;
    if (!fresh && this.loading?.for === signature) return this.loading.state;
    const state = this.ask(signature);
    this.loading = { for: signature, state };
    try {
      return await state;
    } finally {
      if (this.loading?.state === state) this.loading = undefined;
    }
  }

  private async ask(signature: string): Promise<State> {
    const { fetch: fetchImpl } = this.deps;
    const settings = getSettings(this.deps.db);
    const servers: MediaServer[] = [];
    for (const target of settings.libraryRefresh)
      servers.push({ target, name: serverName(target), users: await readUsers(target, fetchImpl) });
    const saved = settings.watched?.users;
    // Nothing chosen yet: everybody, which leaves the fewest to delete
    const chosen = new Set(servers.flatMap((s) => s.users.filter((u) => (saved ? saved.includes(u.key) : !u.disabled)).map((u) => u.key)));
    const data: ServerData[] = [];
    for (const s of servers) {
      const users = s.users.filter((u) => chosen.has(u.key)).map((u) => u.id);
      data.push({ users, items: users.length ? await readItems(s.target, users, fetchImpl) : new Map() });
    }
    this.state = { at: this.now(), for: signature, servers, data, chosen };
    return this.state;
  }

  private match(state: State): { units: UnitFiles[]; unmatched: number } {
    const { db, pathMap } = this.deps;
    const input: MatchInput = {
      titles: listLibraryTitles(db),
      files: listLibraryFiles(db),
      servers: state.data,
      mode: getSettings(db).watched?.mode ?? "all",
      pathMap,
      upcoming: titlesWithEpisodesAfter(db, new Date(this.now()).toISOString().slice(0, 10)),
      kept: new Set(listKeeps(db).map((k) => keepKey(k, k.season))),
    };
    return matchLibrary(input);
  }

  async overview(fresh = false): Promise<WatchedOverview> {
    const settings = getSettings(this.deps.db);
    const mode = settings.watched?.mode ?? "all";
    const empty = { configured: false, users: [], mode, units: [], unmatched: 0, plex: false, at: this.now() };
    if (!settings.libraryRefresh.length) return empty;
    const state = await this.read(fresh);
    const { units, unmatched } = this.match(state);
    return {
      configured: true,
      users: state.servers.flatMap((s) =>
        s.users.map((u) => ({ key: u.key, name: u.name, server: s.name, chosen: state.chosen.has(u.key) })),
      ),
      mode,
      // Only titles, sizes and dates
      units: units.map(({ fileRows: _, row: __, ...unit }) => unit),
      unmatched,
      plex: settings.libraryRefresh.some((t) => t.kind === "plex"),
      at: state.at,
    };
  }

  choose(users: string[], mode: WatchedMode): void {
    setSettings(this.deps.db, { watched: { users, mode } });
  }

  private keyOf(unit: UnitFiles): LibraryKeepKey {
    const { provider, kind, externalId } = unit.row;
    return { provider, kind, externalId, season: unit.season ?? -1 };
  }

  /** Never suggested again, until taken back. */
  async keep(key: string): Promise<void> {
    const state = await this.read(false);
    const unit = this.match(state).units.find((u) => u.key === key);
    if (!unit) throw new Error(msg("gone_skip_changed"));
    addKeep(this.deps.db, { ...this.keyOf(unit), title: unit.title });
  }

  kept() {
    return listKeeps(this.deps.db);
  }

  unkeep(key: LibraryKeepKey): void {
    removeKeep(this.deps.db, key);
  }

  /** Every library file under the real path of its folder; the file itself may be a link and stays one. */
  private async realFiles(): Promise<{ id: number; path: string }[]> {
    const folders = new Map<string, Promise<string>>();
    return mapLimit(listLibraryFiles(this.deps.db), 16, async ({ id, path: file }) => ({ id, path: await realFile(file, folders) }));
  }

  /** The files of a unit, and the library entry behind each video (by its real path). */
  private async collect(unit: UnitFiles, all: { id: number; path: string }[]) {
    const roots = await Promise.all(allowedRoots(getSettings(this.deps.db)).map((r) => fs.realpath(r).catch(() => r)));
    const folders = new Map<string, Promise<string>>();
    const rows = new Map(await Promise.all(unit.fileRows.map(async (f) => [await realFile(f.path, folders), f] as const)));
    // The folder has to lie in the library; a video that is a link moves as a link, what it points to stays
    for (const file of rows.keys()) await resolveInRoots(path.dirname(file), roots);
    const own = new Set(unit.fileRows.map((f) => f.id));
    const others = all.filter((f) => !own.has(f.id)).map((f) => f.path);
    return { files: await filesOf({ kind: unit.kind, videos: [...rows.keys()], others, roots }), rows };
  }

  private describe(e: unknown): string {
    const err = e as NodeJS.ErrnoException;
    if (err.code === "ENOENT") return msg("gone_skip_missing");
    return err.message;
  }

  /** Every file that deleting these would move aside. Changes nothing. */
  async preview(keys: string[], category: Category, years: number): Promise<PreviewUnit[]> {
    const state = await this.read(false);
    const { units } = this.match(state);
    const all = await this.realFiles();
    return mapLimit(keys, 4, async (key): Promise<PreviewUnit> => {
      const unit = units.find((u) => u.key === key);
      const named = { key, title: unit?.title ?? "", year: unit?.year ?? null, season: unit?.season ?? null };
      try {
        if (!unit || !isListed(unit, category, years, this.now())) throw new Error(msg("gone_skip_changed"));
        const { files } = await this.collect(unit, all);
        const held = linked(files);
        return {
          ...named,
          signature: signatureOf(files),
          files: files.map((f) => ({ path: f.path, kind: f.kind, size: f.size, linked: held.has(f.path) })),
          frees: freedBytes(files),
        };
      } catch (e) {
        return { ...named, refused: this.describe(e) };
      }
    });
  }

  /**
   * Moves the files of these aside. The media servers are asked again first; what is not on the list any more, or
   * whose files are not as the preview showed them, is skipped. A film or season goes as a whole or not at all.
   */
  async remove(chosen: { key: string; signature: string }[], category: Category, years: number): Promise<DeleteResult[]> {
    const results = await this.deps.inFileQueue(async () => {
      await this.tidy();
      await this.deps.settleFirst?.();
      // If a server does not answer, nothing is deleted
      const state = await this.read(true);
      const { units } = this.match(state);
      const all = await this.realFiles();
      const out: DeleteResult[] = [];
      for (const { key, signature } of chosen.slice(0, MAX_DELETE)) {
        const unit = units.find((u) => u.key === key);
        const named = { key, title: unit?.title ?? "", season: unit?.season ?? null };
        try {
          if (!unit || !isListed(unit, category, years, this.now())) throw new Skip(msg("gone_skip_changed"));
          const { files, rows } = await this.collect(unit, all);
          if (signatureOf(files) !== signature) throw new Skip(msg("gone_skip_files"));
          if (files.some((f) => isBeingHandled(this.deps.db, f.path))) throw new Skip(msg("gone_skip_busy"));
          const operationIds = await this.moveAside(unit, files, rows);
          out.push({ ...named, status: "deleted", frees: freedBytes(files), operationIds });
        } catch (e) {
          out.push({ ...named, status: e instanceof Failed ? "failed" : "skipped", reason: this.describe(e) });
        }
      }
      return out;
    });
    if (results.some((r) => r.status === "deleted")) {
      this.deps.bus.emit({ type: "library.updated" });
      void this.deps.refresh().catch((err) => this.deps.log.error({ err }, "Refresh failed"));
    }
    return results;
  }

  private restoreOf(unit: UnitFiles, row: LibraryFileRow | undefined): LibraryRestore | null {
    if (!row) return null;
    const { provider, externalId, kind, title, year, poster, imdbId, tmdbId, tvdbId, order, seasonsAsEntries, rootFolder } = unit.row;
    const { path: p, size, season, episode, episodeEnd, episodes, quality, edition, part, wrongTarget } = row;
    return {
      title: { provider, externalId, kind, title, year, poster, imdbId, tmdbId, tvdbId, order, seasonsAsEntries, rootFolder },
      file: { path: p, size, season, episode, episodeEnd, episodes, quality, edition, part, wrongTarget },
    };
  }

  /** The videos last: stopped half way, the film still plays. All of them or none. */
  private async moveAside(unit: UnitFiles, files: UnitFile[], rows: Map<string, LibraryFileRow>): Promise<number[]> {
    const { db, log } = this.deps;
    const ordered = [...files].sort((a, b) => Number(a.kind === "video") - Number(b.kind === "video"));
    const moved: { id: number; from: string; backup: string }[] = [];
    let stamp = this.now();
    try {
      for (const file of ordered) {
        const st = await fs.lstat(file.path);
        if (st.ino !== file.inode || st.size !== file.size || Math.floor(st.mtimeMs) !== file.mtime)
          throw new Error(msg("gone_skip_files"));
        // Never onto a file: a rename would take its place
        while (await exists(backupNameOf(file.path, stamp))) stamp++;
        const backup = backupNameOf(file.path, stamp);
        // Noted before it happens: after a stop the disk says whether it did (`tidy`)
        const { id } = insertOperation(db, {
          jobId: null,
          jobItemId: null,
          action: "delete",
          fromPath: file.path,
          toPath: backup,
          size: file.size,
          inode: file.inode,
          mtime: file.mtime,
          backupPath: backup,
          restore: this.restoreOf(unit, rows.get(file.path)),
          createdDirs: [],
          executedAt: OPEN,
          undoneAt: OPEN,
        });
        try {
          await fs.rename(file.path, backup);
        } catch (e) {
          // Still there: nothing happened. Otherwise (a drive that went away) the note stays until the disk tells
          if (await exists(file.path).catch(() => false)) dropOperation(db, id);
          throw e;
        }
        setOperation(db, id, { executedAt: new Date(this.now()), undoneAt: null });
        moved.push({ id, from: file.path, backup });
      }
    } catch (e) {
      const stuck: string[] = [];
      for (const m of [...moved].reverse()) {
        try {
          if (await exists(m.from)) throw new Error("taken");
          await fs.rename(m.backup, m.from);
          dropOperation(db, m.id);
        } catch (err) {
          stuck.push(m.from);
          // Gone from its name: no entry for it until undo brings it back
          const row = rows.get(m.from);
          if (row) removeLibraryFileByPath(db, row.path);
          log.error({ err, file: m.from, backup: m.backup }, "A file could not be moved back");
        }
      }
      const why = this.describe(e);
      throw new Failed(stuck.length ? msg("gone_error_half", { why, files: stuck.join(", ") }) : why);
    }
    for (const row of rows.values()) removeLibraryFileByPath(db, row.path);
    log.info({ title: unit.title, season: unit.season, files: files.length }, "Moved aside to be deleted");
    return moved.map((m) => m.id);
  }

  /** Deletions that a stop or a lost drive left noted: what the disk says closes them. In the file queue only. */
  private async tidy(): Promise<void> {
    const { db, log } = this.deps;
    for (const op of openDeletes(db)) {
      // A drive that hangs or is not there: it waits
      if ((await isThere(path.dirname(op.fromPath))) !== true) continue;
      try {
        const [there, aside] = [await exists(op.fromPath), await exists(op.toPath)];
        if (aside && !there) {
          setOperation(db, op.id, { executedAt: new Date(this.now()), undoneAt: null });
          if (op.restore) removeLibraryFileByPath(db, op.restore.file.path);
          this.deps.bus.emit({ type: "library.updated" });
        } else if (there && !aside) dropOperation(db, op.id);
      } catch (err) {
        log.error({ err, file: op.fromPath }, "A deletion could not be tidied up");
      }
    }
  }

  /** At the start and now and then. */
  recover(): Promise<void> {
    if (!openDeletes(this.deps.db).length) return Promise.resolve();
    return this.deps.inFileQueue(() => this.tidy());
  }
}

/** The path with its folder resolved; the name is left alone. */
async function realFile(file: string, folders: Map<string, Promise<string>>): Promise<string> {
  const dir = path.dirname(file);
  let real = folders.get(dir);
  if (!real) {
    real = fs.realpath(dir).catch(() => dir);
    folders.set(dir, real);
  }
  return path.join(await real, path.basename(file));
}

class Skip extends Error {}
class Failed extends Error {}
