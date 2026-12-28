/**
 * "Can go": films and seasons that were watched long ago, or never, according to the media servers, and deleting the
 * ones the user picks. Deleting moves the files aside like a replaced file (`*.namarr-bak-*`); they are deleted for
 * good where the backups are. Nothing is picked or deleted on its own, and nothing is written to the media servers.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { backupNameOf, mapLimit, resolveInRoots } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import {
  addKeep,
  allowedRoots,
  type Db,
  dropOperation,
  getLibraryFileById,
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
  putBackLibraryFile,
  removeKeep,
  removeLibraryFileByPath,
  setOperation,
  setSettings,
  titlesWithEpisodesAfter,
} from "@namarr/db";
import { isExtra } from "~/lib/library-copies";
import { type Category, isListed, type Unit, type WatchedMode } from "~/lib/watched";
import { olderBackups } from "./backups.server.ts";
import type { EventBus } from "./events.server.ts";
import { isThere } from "./job-recovery.server.ts";
import { type FetchLike, type MediaServer, readItems, readUsers, serverName } from "./media-state.server.ts";
import { filesOf, freedBytes, linked, signatureOf, type UnitFile } from "./watched-files.server.ts";
import { filmWatches, keepKey, type MatchInput, matchLibrary, type ServerData, type UnitFiles } from "./watched-match.server.ts";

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
  /** A Plex server cannot tell what was never watched. */
  neverOff: boolean;
  /** Nobody has said yet whose state counts: the people are preselected, and nothing is listed. */
  unchosen: boolean;
  /** A chosen person is not on the servers any more: nothing is listed until the choice is made again. */
  stale: boolean;
  /** People the servers have and the choice does not know yet; they do not count. */
  newUsers: string[];
  /** Backups are deleted for good after so many days; unset: they stay. */
  backupDays?: number;
  at: number;
};

export type PreviewFile = { path: string; kind: UnitFile["kind"]; size: number; linked: boolean };
export type PreviewUnit = Pick<Unit, "key" | "title" | "year" | "season"> &
  /** `older`: backups of earlier versions of these files, which stay. */
  (
    | {
        signature: string;
        files: PreviewFile[];
        frees: number;
        older: { path: string; size: number; goes: boolean }[];
        /** As said before the click; deleting is refused if it is another by then. */
        backupDays?: number;
      }
    | { refused: string }
  );

export type DeleteResult = {
  key: string;
  title: string;
  season: number | null;
  status: "deleted" | "skipped" | "failed";
  reason?: string;
  frees?: number;
  operationIds?: number[];
};

/** What may be deleted right now, by key. */
export type Eligible = (state: WatchedState) => Map<string, UnitFiles>;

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

export type WatchedState = {
  /** When the answer was complete. */
  readAt: number;
  at: number;
  for: string;
  servers: MediaServer[];
  data: ServerData[];
  chosen: Set<string>;
  unchosen: boolean;
  stale: boolean;
  newUsers: string[];
  neverOff: boolean;
};

/** Older than this when the file queue is free: the media server has to be asked again. */
const STALE_MS = 60_000;

export class WatchedService {
  private state?: WatchedState;
  private loading?: { for: string; state: Promise<WatchedState> };

  constructor(private readonly deps: Deps) {}

  private now() {
    return (this.deps.now ?? Date.now)();
  }

  private signature(): string {
    const { libraryRefresh, watched } = getSettings(this.deps.db);
    return JSON.stringify([libraryRefresh, watched?.users ?? null, watched?.known ?? null]);
  }

  /** What the media servers say, asked again when older than a few minutes, the settings changed, or `fresh`. */
  async read(fresh: boolean): Promise<WatchedState> {
    const signature = this.signature();
    if (!fresh && this.state?.for === signature && this.now() - this.state.readAt < KEEP_STATE_MS) return this.state;
    if (!fresh && this.loading?.for === signature) return this.loading.state;
    const state = this.ask(signature);
    this.loading = { for: signature, state };
    try {
      return await state;
    } finally {
      if (this.loading?.state === state) this.loading = undefined;
    }
  }

  private async ask(signature: string): Promise<WatchedState> {
    const { fetch: fetchImpl } = this.deps;
    const at = this.now();
    const settings = getSettings(this.deps.db);
    const servers: MediaServer[] = [];
    for (const target of settings.libraryRefresh)
      servers.push({ target, name: serverName(target), users: await readUsers(target, fetchImpl) });
    const present = new Set(servers.flatMap((s) => s.users.map((u) => u.key)));
    const saved = settings.watched?.users;
    // Nothing chosen yet: everybody, which leaves the fewest to delete
    const chosen = new Set(servers.flatMap((s) => s.users.filter((u) => (saved ? saved.includes(u.key) : !u.disabled)).map((u) => u.key)));
    // Without a media server there is nobody to choose
    const unchosen = !saved && servers.length > 0;
    // A person or a server that is gone, or that goes by another address now: what they watched would not count
    const stale = servers.length > 0 && Boolean(saved?.some((key) => !present.has(key)));
    const known = settings.watched?.known;
    const newUsers = known ? servers.flatMap((s) => s.users.filter((u) => !known.includes(u.key)).map((u) => u.name)) : [];
    const data: ServerData[] = [];
    let neverOff = false;
    for (const s of servers) {
      const users = s.users.filter((u) => chosen.has(u.key)).map((u) => u.id);
      if (unchosen || stale || !users.length) continue;
      const { items, since, lostHistory } = await readItems(s.target, users, fetchImpl);
      neverOff ||= Boolean(lostHistory);
      data.push({ users, items, since: lostHistory ? undefined : since });
    }
    this.state = { readAt: this.now(), at, for: signature, servers, data, chosen, unchosen, stale, newUsers, neverOff };
    return this.state;
  }

  match(state: WatchedState): { units: UnitFiles[]; unmatched: number } {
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

  /** What the servers say about each film, by title id. */
  films(state: WatchedState) {
    const { db, pathMap } = this.deps;
    const mode = getSettings(db).watched?.mode ?? "all";
    return filmWatches({ titles: listLibraryTitles(db), files: listLibraryFiles(db), servers: state.data, pathMap, mode });
  }

  /** The units of the lists of this category and age. */
  private listed(category: Category, years: number): Eligible {
    return (state) => new Map(this.match(state).units.flatMap((u) => (isListed(u, category, years, this.now()) ? [[u.key, u]] : [])));
  }

  async overview(fresh = false): Promise<WatchedOverview> {
    const settings = getSettings(this.deps.db);
    const mode = settings.watched?.mode ?? "all";
    const empty = {
      configured: false,
      users: [],
      mode,
      units: [],
      unmatched: 0,
      plex: false,
      neverOff: false,
      unchosen: false,
      stale: false,
      newUsers: [],
      at: this.now(),
    };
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
      // What Plex cannot tell matters only while its people count
      plex: state.servers.some((s) => s.target.kind === "plex" && s.users.some((u) => state.chosen.has(u.key))),
      neverOff: state.neverOff,
      unchosen: state.unchosen,
      stale: state.stale,
      newUsers: state.newUsers,
      backupDays: settings.backupDays,
      at: state.at,
    };
  }

  /** Saved at once; who is on the servers is noted with it, asked first if namarr does not know since its start. */
  async choose(users: string[], mode: WatchedMode): Promise<void> {
    const everybody = () => this.state?.servers.flatMap((s) => s.users.map((u) => u.key));
    const known = everybody() ?? getSettings(this.deps.db).watched?.known;
    setSettings(this.deps.db, { watched: { users, mode, known } });
    if (this.state) return;
    try {
      await this.read(false);
    } catch {
      // Without an answer nobody is noted; the page says what is wrong
      return;
    }
    const current = getSettings(this.deps.db).watched!;
    setSettings(this.deps.db, { watched: { ...current, known: everybody() } });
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
  private async realFiles(): Promise<{ id: number; titleId: number; path: string }[]> {
    const folders = new Map<string, Promise<string>>();
    return mapLimit(listLibraryFiles(this.deps.db), 16, async ({ id, titleId, path: file }) => ({
      id,
      titleId,
      path: await realFile(file, folders),
    }));
  }

  /** The files of a unit, and the library entry behind each video (by its real path). */
  private async collect(unit: UnitFiles, all: { id: number; titleId: number; path: string }[]) {
    const roots = await Promise.all(allowedRoots(getSettings(this.deps.db)).map((r) => fs.realpath(r).catch(() => r)));
    const folders = new Map<string, Promise<string>>();
    const rows = new Map(await Promise.all(unit.fileRows.map(async (f) => [await realFile(f.path, folders), f] as const)));
    // The folder has to lie in the library; a video that is a link moves as a link, what it points to stays
    for (const file of rows.keys()) await resolveInRoots(path.dirname(file), roots);
    const own = new Set(unit.fileRows.map((f) => f.id));
    const videos = [...rows.keys()];
    // A trailer of this film is one of its extras, also where the library lists it
    const extras = new Map<string, number>();
    const others: string[] = [];
    for (const f of all) {
      if (own.has(f.id)) continue;
      if (unit.kind === "movie" && f.titleId === unit.titleId && isExtra(f.path)) extras.set(f.path, f.id);
      else others.push(f.path);
    }
    const files = await filesOf({ kind: unit.kind, videos, others, roots });
    for (const f of files) {
      const id = extras.get(f.path);
      const row = id === undefined ? undefined : getLibraryFileById(this.deps.db, id);
      if (row) rows.set(f.path, row);
    }
    return { files, rows };
  }

  private describe(e: unknown): string {
    const err = e as NodeJS.ErrnoException;
    if (err.code === "ENOENT") return msg("gone_skip_missing");
    if (err.code === "ENAMETOOLONG") return msg("gone_skip_name");
    return err.message;
  }

  /** Every file that deleting these would move aside. Changes nothing. */
  preview(keys: string[], category: Category, years: number): Promise<PreviewUnit[]> {
    return this.previewOf(keys, this.listed(category, years));
  }

  /** Like `preview`, of what `eligible` allows. */
  async previewOf(keys: string[], eligible: Eligible): Promise<PreviewUnit[]> {
    const state = await this.read(false);
    const units = eligible(state);
    const all = await this.realFiles();
    const { backupDays } = getSettings(this.deps.db);
    return mapLimit(keys, 4, async (key): Promise<PreviewUnit> => {
      const unit = units.get(key);
      const named = { key, title: unit?.title ?? "", year: unit?.year ?? null, season: unit?.season ?? null };
      try {
        if (!unit) throw new Error(msg("gone_skip_changed"));
        const { files, rows } = await this.collect(unit, all);
        const held = linked(files);
        const going = new Map(files.map((f) => [f.path, { inode: f.inode, size: f.size, title: this.restoreOf(unit, rows.get(f.path)) }]));
        const older = await olderBackups(this.deps.db, going);
        return {
          ...named,
          signature: signatureOf(files),
          files: files.map((f) => ({ path: f.path, kind: f.kind, size: f.size, linked: held.has(f.path) })),
          frees: freedBytes(files),
          older: older.map(({ path: p, size, goes }) => ({ path: p, size, goes })),
          backupDays,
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
  remove(
    chosen: { key: string; signature: string }[],
    category: Category,
    years: number,
    /** As the preview said it. */
    backupDays?: number,
  ): Promise<DeleteResult[]> {
    return this.removeOf(chosen, this.listed(category, years), backupDays);
  }

  async removeOf(chosen: { key: string; signature: string }[], eligible: Eligible, backupDays?: number): Promise<DeleteResult[]> {
    // Asked outside the file queue: a slow server holds up no rename. If one does not answer, nothing is deleted
    const state = await this.read(true);
    const results = await this.deps.inFileQueue(async () => {
      await this.tidy();
      await this.deps.settleFirst?.();
      const refused =
        state.stale || state.unchosen
          ? msg("gone_skip_people")
          : getSettings(this.deps.db).backupDays !== backupDays
            ? msg("gone_skip_retention")
            : state.for !== this.signature()
              ? msg("gone_skip_changed")
              : this.now() - state.readAt > STALE_MS
                ? msg("gone_skip_stale")
                : undefined;
      if (refused) return chosen.map(({ key }): DeleteResult => ({ key, title: "", season: null, status: "skipped", reason: refused }));
      const units = eligible(state);
      const all = await this.realFiles();
      const out: DeleteResult[] = [];
      for (const { key, signature } of chosen.slice(0, MAX_DELETE)) {
        const unit = units.get(key);
        const named = { key, title: unit?.title ?? "", season: unit?.season ?? null };
        try {
          if (!unit) throw new Skip(msg("gone_skip_changed"));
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
    const {
      provider,
      externalId,
      kind,
      title,
      year,
      poster,
      imdbId,
      tmdbId,
      tvdbId,
      order,
      seasonsAsEntries,
      rootFolder,
      ignored,
      ignoredSeasons,
    } = unit.row;
    const { path: p, size, season, episode, episodeEnd, episodes, quality, edition, part, wrongTarget } = row;
    return {
      title: {
        provider,
        externalId,
        kind,
        title,
        year,
        poster,
        imdbId,
        tmdbId,
        tvdbId,
        order,
        seasonsAsEntries,
        rootFolder,
        ignored,
        ignoredSeasons,
      },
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
        while (await isName(backupNameOf(file.path, stamp))) stamp++;
        const backup = backupNameOf(file.path, stamp);
        const row = rows.get(file.path);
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
          restore: this.restoreOf(unit, row),
          createdDirs: [],
          executedAt: OPEN,
          undoneAt: OPEN,
        });
        const entry = { id, from: file.path, backup };
        try {
          await fs.rename(file.path, backup);
        } catch (e) {
          // A network drive can report an error for a rename that arrived: the disk tells
          const [there, aside] = [await isName(file.path), await isName(backup)];
          if (there && !aside) dropOperation(db, id);
          // It goes back with the others; the note stays open, so a stop before that is tidied up
          else if (aside && !there) moved.push(entry);
          // Neither: a drive that went away. The note stays until the disk tells
          throw e;
        }
        this.noteAside(id, row?.path);
        moved.push(entry);
      }
    } catch (e) {
      const stuck: string[] = [];
      for (const m of [...moved].reverse()) {
        try {
          if (await isName(m.from)) throw new Error("taken");
          await fs.rename(m.backup, m.from).catch(async (err) => {
            if (!(await isName(m.from)) || (await isName(m.backup))) throw err;
          });
          const row = rows.get(m.from);
          db.transaction(() => {
            dropOperation(db, m.id);
            if (row) putBackLibraryFile(db, row);
          });
        } catch (err) {
          stuck.push(m.from);
          // Where the disk says it is aside, history and library say so too
          if (await isName(m.backup).catch(() => false)) this.noteAside(m.id, rows.get(m.from)?.path);
          log.error({ err, file: m.from, backup: m.backup }, "A file could not be moved back");
        }
      }
      const why = this.describe(e);
      throw new Failed(stuck.length ? msg("gone_error_half", { why, files: stuck.join(", ") }) : why);
    }
    log.info({ title: unit.title, season: unit.season, files: files.length }, "Moved aside to be deleted");
    return moved.map((m) => m.id);
  }

  /** A file is aside: history and library say so in one step, whatever happens next. */
  private noteAside(id: number, libraryPath: string | undefined): void {
    const { db } = this.deps;
    db.transaction(() => {
      setOperation(db, id, { executedAt: new Date(this.now()), undoneAt: null });
      if (libraryPath) removeLibraryFileByPath(db, libraryPath);
    });
  }

  /** Deletions that a stop or a lost drive left noted: what the disk says closes them. In the file queue only. */
  private async tidy(): Promise<void> {
    const { db, log } = this.deps;
    for (const op of openDeletes(db)) {
      // A drive that hangs or is not there: it waits
      if ((await isThere(path.dirname(op.fromPath))) !== true) continue;
      try {
        const [there, aside] = [await isName(op.fromPath), await isName(op.toPath)];
        if (aside && !there) {
          this.noteAside(op.id, op.restore?.file.path);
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

/** Whether there is something of this name, a link too. */
const isName = (file: string) =>
  fs.lstat(file).then(
    () => true,
    (e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT" || e.code === "ENAMETOOLONG") return false;
      throw e;
    },
  );

class Skip extends Error {}
class Failed extends Error {}
