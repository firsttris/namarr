/**
 * The music library: the albums in the music folders. A scan only reads (tags and headers), only what is new or
 * changed, and drops only what is really gone. It runs beside the jobs, not in their queue, so that a large collection
 * keeps no film waiting; the releases are looked up after it, one album at a time.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type AlbumUnit,
  albumFolder,
  albumIdentity,
  albumStats,
  albumUnits,
  isDiscFolder,
  isInside,
  isMainFile,
  type MatchResult,
  type MediaCandidate,
  type MetadataProvider,
  type MusicFile,
  matchAll,
  msg,
  namedRelease,
  type ProbeInfo,
  pacer,
  parsedMusic,
  resolveInRoots,
  scan,
  songsOf,
  wrongName,
} from "@namarr/core";
import { embeddedPicture, readHeader, TagError } from "@namarr/core/tags";
import {
  albumByKey,
  albumByRelease,
  allowedRoots,
  type Db,
  deleteAlbum,
  deleteAlbumsOutside,
  deleteEmptyAlbums,
  deleteTracks,
  getAlbum,
  getSettings,
  insertAlbum,
  type LibraryAlbumRow,
  type LibraryTrackRow,
  listAlbums,
  listOverrides,
  musicFolder,
  musicFolderById,
  resolveFormats,
  tracksBelow,
  tracksOfAlbum,
  updateAlbum,
  updateMusicFolder,
  updateTrack,
  upsertTrack,
} from "@namarr/db";
import { AUTO_APPROVE } from "~/lib/constants";
import type { EventBus } from "./events.server.ts";
import { PICTURE } from "./job-tags.server.ts";

/** Formats whose tags namarr reads. */
const TAGGED = new Set(["flac", "mp3", "m4a", "m4b", "ogg", "opus"]);
/** Sources that did not answer in a row before the lookups stop until the next scan. */
const GIVE_UP = 3;
/** While reading and looking up, pages are told no more often: each time they fetch the whole list again. */
const TELL_EVERY_MS = 5000;

type Deps = {
  db: Db;
  bus: EventBus;
  log: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
  /** The music source. */
  provider: () => MetadataProvider | undefined;
  /** Lengths of files; only asked of albums that are looked up. */
  probe?: (file: string) => Promise<ProbeInfo | undefined>;
  /** For tests. */
  read?: typeof readHeader;
};

export type MusicScanState = { status: "pending" | "scanning"; done: number; total: number };

export type MusicRoot = { path: string; name: string };

export const musicRoots = (s: { folders: { path: string; name: string; kind: string }[] }): MusicRoot[] => [
  ...new Map(s.folders.filter((f) => f.kind === "music").map((f) => [f.path, { path: f.path, name: f.name }])).values(),
];

type Known = Pick<LibraryTrackRow, "id" | "albumId" | "path" | "size" | "mtime" | "tags" | "damaged" | "duration">;

const formatOf = (file: string) => path.extname(file).slice(1).toLowerCase();

const asFile = (t: Known): MusicFile => ({
  path: t.path,
  tags: t.tags ?? undefined,
  damaged: t.damaged,
  duration: t.duration ?? undefined,
});

type Read = Pick<LibraryTrackRow, "tags" | "damaged" | "embedded">;

export class MusicLibrary {
  private readonly running = new Map<string, MusicScanState & { abort: AbortController }>();
  private scans: Promise<unknown> = Promise.resolve();
  private matching?: Promise<void>;
  private matchAgain = false;
  private told = 0;
  /** By music folder: the album folders that runs have touched and that are still to be read. */
  private readonly queued = new Map<string, Set<string>>();

  constructor(private readonly deps: Deps) {}

  /** Something changed, more is to come; the end of a scan or a lookup says so by itself. */
  private tell(): void {
    if (Date.now() - this.told < TELL_EVERY_MS) return;
    this.told = Date.now();
    this.deps.bus.emit({ type: "library.updated" });
  }

  state(root: string): MusicScanState | undefined {
    const s = this.running.get(root);
    return s && { status: s.status, done: s.done, total: s.total };
  }

  cancel(root: string): void {
    this.running.get(root)?.abort.abort();
  }

  /** Queues a scan of one music folder; the number names this run of it. */
  start(root: string): number {
    const row = musicFolder(this.deps.db, root);
    const current = this.running.get(root);
    if (current) return runRef(row.id, row.run);
    const run = row.run + 1;
    updateMusicFolder(this.deps.db, row.id, { run });
    const abort = new AbortController();
    this.running.set(root, { status: "pending", done: 0, total: 0, abort });
    this.scans = this.scans
      .then(() => this.scan(root, abort.signal))
      .catch((err) => {
        this.deps.log.error({ err, folder: root }, "The music folder could not be read");
        updateMusicFolder(this.deps.db, row.id, { error: (err as Error).message });
      })
      .finally(() => {
        this.running.delete(root);
        this.deps.bus.emit({ type: "library.updated" });
        this.lookUp();
      });
    return runRef(row.id, run);
  }

  /** The row and run a number from {@link start} stands for. */
  result(ref: number) {
    return musicFolderById(this.deps.db, Math.floor(-ref / RUNS));
  }

  /** Until every queued scan and lookup is done. */
  async idle(): Promise<void> {
    let seen: Promise<unknown>;
    do {
      seen = this.scans;
      await seen;
      await this.matching;
    } while (seen !== this.scans || this.running.size || this.matching);
  }

  /**
   * After a run or an undo moved or changed files: their album folders are read again, not the whole collection. Queued
   * behind what runs, so that a scan that has passed the folder already does not swallow it.
   */
  touched(files: string[]): void {
    const music = files.filter((f) => isMainFile(f, "music") || PICTURE.test(path.basename(f)));
    if (!music.length) return;
    // Of music folders inside one another the innermost one has the file, as in a scan
    const roots = musicRoots(getSettings(this.deps.db))
      .map((r) => r.path)
      .sort((a, b) => b.length - a.length);
    const byRoot = new Map<string, string[]>();
    for (const file of music) {
      const root = roots.find((r) => isInside(file, r));
      if (root) byRoot.set(root, [...(byRoot.get(root) ?? []), albumFolder(file).folder]);
    }
    for (const [root, folders] of byRoot) {
      const waiting = this.queued.get(root);
      if (waiting) {
        for (const folder of folders) waiting.add(folder);
        continue;
      }
      this.queued.set(root, new Set(folders));
      this.scans = this.scans
        .then(() => this.rereadQueued(root))
        .catch((err) => this.deps.log.error({ err, folder: root }, "The music folder could not be read"))
        .finally(() => {
          this.deps.bus.emit({ type: "library.updated" });
          this.lookUp();
        });
    }
  }

  /** Folders not read within `settings.libraryScanHours`, as for films and series. */
  scheduledRescan(): number {
    const settings = getSettings(this.deps.db);
    const hours = settings.libraryScanHours ?? 0;
    if (hours <= 0) return 0;
    const cutoff = Date.now() - hours * 3600_000;
    let started = 0;
    for (const { path: root } of musicRoots(settings)) {
      const last = musicFolder(this.deps.db, root).scannedAt;
      if (this.running.has(root) || (last && last.getTime() > cutoff)) continue;
      this.start(root);
      started++;
    }
    return started;
  }

  private async scan(root: string, signal: AbortSignal): Promise<void> {
    const { db } = this.deps;
    const state = this.running.get(root)!;
    state.status = "scanning";
    const settings = getSettings(db);
    const roots = musicRoots(settings);
    deleteAlbumsOutside(
      db,
      roots.map((r) => r.path),
    );
    const row = musicFolder(db, root);
    const real = await resolveInRoots(root, allowedRoots(settings));
    // A folder that cannot be read says nothing: everything stays as it was
    await fs.readdir(real);
    // A music folder inside another one is read on its own
    const inner: string[] = [];
    for (const other of roots) {
      if (other.path === root) continue;
      const theirs = await resolveInRoots(other.path, allowedRoots(settings)).catch(() => undefined);
      if (theirs && theirs !== real && isInside(theirs, real)) inner.push(theirs);
    }
    const own = (file: string) => !inner.some((dir) => isInside(file, dir));
    const found = (await scan(real, { media: "music", signal })).files.filter((f) => own(f.path));
    if (signal.aborted) return;
    const known = new Map(
      tracksBelow(db, real)
        .filter((t) => own(t.path))
        .map((t) => [t.path, t]),
    );
    // An empty mount point looks like this: nothing is taken as gone
    if (!found.length && known.size) {
      updateMusicFolder(db, row.id, { scannedAt: new Date(), added: 0, gone: 0, files: 0, empty: true, error: null });
      return;
    }
    const result = await this.take(root, real, found, known, signal, state);
    if (!result) return;
    // Covers come and go without a track changing, and the album format may be another one by now
    const breathe = pacer();
    for (const album of listAlbums(db, [root])) {
      await this.recompute(album.id);
      await breathe();
    }
    const { added, gone, read } = result;
    updateMusicFolder(db, row.id, { scannedAt: new Date(), added, gone, files: found.length, empty: false, error: null });
    this.deps.log.info({ folder: root, files: found.length, read, added, gone }, "Music folder read");
  }

  /** The album folders queued by {@link touched}, with their disc folders; the rest of the collection is not looked at. */
  private async rereadQueued(root: string): Promise<void> {
    const { db } = this.deps;
    const folders = this.queued.get(root) ?? new Set<string>();
    this.queued.delete(root);
    const settings = getSettings(db);
    const real = await resolveInRoots(root, allowedRoots(settings));
    // A drive that is away, or its empty mount point, says nothing
    if (!(await fs.readdir(real)).length) return;
    // The files may be named through the music folder as the settings have it, or through its real path
    const wanted = new Set([...folders].map((f) => (isInside(f, root) ? path.join(real, path.relative(root, f)) : f)));
    const found: Found[] = [];
    for (const folder of wanted) found.push(...(await albumListing(folder)));
    const known = new Map(
      [...wanted]
        .flatMap((folder) => tracksBelow(db, folder))
        .filter((t) => wanted.has(albumFolder(t.path).folder))
        .map((t) => [t.path, t]),
    );
    const albums = new Set([...known.values()].flatMap((t) => (t.albumId === null ? [] : [t.albumId])));
    await this.take(root, real, found, known);
    for (const folder of wanted) for (const t of tracksBelow(db, folder)) if (t.albumId !== null) albums.add(t.albumId);
    for (const id of albums) await this.recompute(id);
  }

  /** Brings the tracks and albums up to what was found; `known`: what the library had of the same folders. */
  private async take(
    root: string,
    real: string,
    found: Found[],
    known: Map<string, LibraryTrackRow>,
    signal?: AbortSignal,
    state?: MusicScanState,
  ): Promise<{ added: number; gone: number; read: number } | undefined> {
    const { db } = this.deps;
    const changed = new Set(
      found
        .filter((f) => known.get(f.path)?.size !== f.size || known.get(f.path)?.mtime !== Math.floor(f.mtime.getTime()))
        .map((f) => f.path),
    );
    const present = new Set(found.map((f) => f.path));
    const gone: LibraryTrackRow[] = [];
    for (const [file, track] of known) {
      if (present.has(file)) continue;
      // Only what is surely not there: a part of the drive can fail to answer
      const there = await fs.lstat(file).then(
        () => true,
        (e: NodeJS.ErrnoException) => e.code !== "ENOENT" && e.code !== "ENOTDIR",
      );
      if (!there) gone.push(track);
    }

    const folders = new Map<string, typeof found>();
    for (const file of found) {
      const { folder } = albumFolder(file.path);
      folders.set(folder, [...(folders.get(folder) ?? []), file]);
    }
    const dirty = new Set(gone.map((t) => albumFolder(t.path).folder));
    deleteTracks(
      db,
      gone.map((t) => t.id),
    );
    if (state) state.total = changed.size;
    const breathe = pacer();
    let added = 0;
    for (const [folder, files] of folders) {
      if (signal?.aborted) return;
      if (!dirty.has(folder) && !files.some((f) => changed.has(f.path))) continue;
      const read = new Map<string, Read>();
      const current: MusicFile[] = [];
      for (const file of files) {
        const before = known.get(file.path);
        if (!changed.has(file.path)) {
          current.push(asFile(before!));
          continue;
        }
        const now = await this.read(file.path, file.size);
        if (state) state.done++;
        await breathe();
        // Not readable right now: what was known of it stays
        if (!now) {
          if (before) current.push(asFile(before));
          continue;
        }
        read.set(file.path, now);
        current.push({ path: file.path, tags: now.tags ?? undefined, damaged: now.damaged });
      }
      db.transaction(() => {
        const units = albumUnits(folder, current, real);
        const grouped = new Set(units.flatMap((u) => u.files.map((f) => f.path)));
        const loose = current.filter((f) => !grouped.has(f.path));
        for (const unit of [...units, ...(loose.length ? [{ files: loose } as AlbumUnit] : [])]) {
          const ids = unit.files.map((f) => known.get(f.path)?.albumId ?? undefined);
          const albumId = unit.key ? this.albumFor(unit, root, ids).id : null;
          for (const member of unit.files) {
            const file = files.find((f) => f.path === member.path)!;
            const now = read.get(member.path);
            const before = known.get(member.path);
            if (!now) {
              updateTrack(db, before!.id, { albumId });
              continue;
            }
            if (!before && albumId !== null) added++;
            upsertTrack(db, {
              albumId,
              path: member.path,
              size: file.size,
              mtime: Math.floor(file.mtime.getTime()),
              format: formatOf(member.path),
              tags: now.tags,
              damaged: now.damaged,
              embedded: now.embedded,
              duration: null,
              disc: null,
              position: null,
              wrongTarget: null,
            });
          }
        }
      });
      this.tell();
    }
    deleteEmptyAlbums(db);
    return { added, gone: gone.length, read: changed.size };
  }

  /** Tags and whether there is a picture inside; undefined: the file could not be opened. */
  private async read(file: string, size: number): Promise<Read | undefined> {
    const ext = formatOf(file);
    if (!size) return { tags: null, damaged: true, embedded: false };
    if (!TAGGED.has(ext)) return { tags: null, damaged: false, embedded: false };
    try {
      const { tags, picture } = await (this.deps.read ?? readHeader)(file);
      return { tags, damaged: false, embedded: picture };
    } catch (e) {
      if (!(e instanceof TagError)) {
        this.deps.log.warn({ err: e, file }, "A music file could not be read");
        return undefined;
      }
      // A layout namarr does not handle is no damage; its picture may still be found
      const damaged = e.code === "unreadable" || Boolean(e.notMusic);
      return { tags: null, damaged, embedded: !damaged && Boolean(await embeddedPicture(file).catch(() => undefined)) };
    }
  }

  /** `before`: the albums the files of the unit were in. One whose files all stay together keeps what was chosen. */
  private albumFor(unit: AlbumUnit, root: string, before: (number | undefined)[]): LibraryAlbumRow {
    const found = albumByKey(this.deps.db, unit.key);
    if (found) return found;
    const [old, ...more] = new Set(before.filter((id) => id !== undefined));
    if (old !== undefined && !more.length) {
      const paths = new Set(unit.files.map((f) => f.path));
      const album = getAlbum(this.deps.db, old);
      if (album && tracksOfAlbum(this.deps.db, old).every((t) => paths.has(t.path))) {
        updateAlbum(this.deps.db, old, { key: unit.key, aliases: [...album.aliases, album.key] });
        return { ...album, key: unit.key };
      }
    }
    const identity = albumIdentity(unit.files);
    return insertAlbum(this.deps.db, {
      key: unit.key,
      rootFolder: root,
      title: identity.title,
      artist: identity.artist ?? null,
      year: identity.year ?? null,
      compilation: identity.compilation,
      addedAt: new Date(),
    });
  }

  setIgnored(albumId: number, ignored: boolean): void {
    updateAlbum(this.deps.db, albumId, { ignored });
    this.deps.bus.emit({ type: "library.updated" });
    if (!ignored) this.lookUp();
  }

  /** "Wrong album": releases to choose from. */
  async search(query: string): Promise<MediaCandidate[]> {
    return (await this.source().searchAlbum({ album: query })).slice(0, 20);
  }

  /** The release chosen by hand: sure, and never looked up again. Returns the album it is in now. */
  async assign(albumId: number, releaseId: string): Promise<number> {
    const { db, bus } = this.deps;
    const release = await this.source().album(releaseId);
    const album = getAlbum(db, albumId);
    if (!album) throw new Error("Album not found");
    const same = albumByRelease(db, release.id, album.id);
    const into = same ?? album;
    if (same) this.merge(album, same);
    updateAlbum(db, into.id, { releaseId: release.id, release, sure: true, manual: true });
    await this.recompute(into.id);
    bus.emit({ type: "library.updated" });
    return into.id;
  }

  private source() {
    const music = this.deps.provider()?.music;
    if (!music) throw new Error(msg("matcher_reason_noMusicSource"));
    return music;
  }

  private merge(from: LibraryAlbumRow, into: LibraryAlbumRow): void {
    const { db } = this.deps;
    db.transaction(() => {
      for (const t of tracksOfAlbum(db, from.id)) updateTrack(db, t.id, { albumId: into.id });
      updateAlbum(db, into.id, { aliases: [...new Set([...into.aliases, from.key, ...from.aliases])] });
      deleteAlbum(db, from.id);
    });
  }

  /** What the list shows of an album, from its files and the release. Also writes where each file is on the release. */
  async recompute(albumId: number): Promise<void> {
    const { db } = this.deps;
    const album = getAlbum(db, albumId);
    if (!album) return;
    const tracks = tracksOfAlbum(db, albumId);
    if (!tracks.length) return deleteAlbum(db, albumId);
    const settings = getSettings(db);
    const files = tracks.map(asFile);
    const identity = albumIdentity(files);
    const release = album.sure ? (album.release ?? undefined) : undefined;
    const stats = albumStats(files, release);
    const template = resolveFormats(settings, {}).album.template;
    const root = await resolveInRoots(album.rootFolder, allowedRoots(settings)).catch(() => album.rootFolder);
    let wrongNames = 0;
    db.transaction(() => {
      for (const [i, track] of tracks.entries()) {
        const place = stats.places.get(track.path);
        const wrongTarget = (place && release && wrongName(files[i]!, place, release, template, root)) || null;
        if (wrongTarget) wrongNames++;
        const disc = place?.disc ?? null;
        const position = place?.position ?? null;
        if (track.disc !== disc || track.position !== position || track.wrongTarget !== wrongTarget)
          updateTrack(db, track.id, { disc, position, wrongTarget });
      }
    });
    const folders = [...new Set(tracks.map((t) => albumFolder(t.path).folder))].sort();
    const coverFile = await coverOf(folders, [...new Set(tracks.map((t) => path.dirname(t.path)))]);
    const now = {
      folders,
      title: release?.title || identity.title,
      artist: release?.artist ?? identity.artist ?? null,
      year: release?.year ?? identity.year ?? null,
      compilation: release?.compilation ?? identity.compilation,
      songs: stats.songs,
      total: stats.total ?? null,
      missing: stats.missing,
      duplicates: stats.duplicates,
      wrongNames,
      tagsMissing: stats.tagsMissing,
      damaged: stats.damaged,
      coverFile: coverFile ?? null,
      coverVersion: await coverVersion(coverFile, tracks),
      embedded: tracks.some((t) => t.embedded),
      size: tracks.reduce((sum, t) => sum + t.size, 0),
      titles: [
        ...new Set([
          ...files.map((f) => parsedMusic(f).music!).map((m) => m.tags.title ?? m.names.title ?? ""),
          ...(release?.tracks?.map((t) => t.title) ?? []),
        ]),
      ]
        .filter(Boolean)
        .join("\n"),
      formats: [...new Set(tracks.map((t) => t.format))].sort(),
    };
    // Unchanged it is not written: a scan goes over every album
    const same = Object.entries(now).every(([key, value]) => JSON.stringify(album[key as keyof typeof now]) === JSON.stringify(value));
    if (!same) updateAlbum(db, albumId, now);
  }

  /** What a lookup goes by; when it is another, the album is looked up again. */
  private facts(files: MusicFile[]): string {
    const { title, artist, year, trackTotal } = albumIdentity(files);
    return JSON.stringify([namedRelease(files) ?? null, title, artist ?? null, year ?? null, trackTotal ?? null, songsOf(files).length]);
  }

  /** Looks up, in the background, the albums that are new or changed. */
  private lookUp(): void {
    if (this.matching) {
      this.matchAgain = true;
      return;
    }
    this.matching = this.lookUpAll()
      .catch((err) => this.deps.log.error({ err }, "Albums could not be looked up"))
      .finally(() => {
        this.matching = undefined;
        if (this.matchAgain) {
          this.matchAgain = false;
          this.lookUp();
        }
      });
  }

  private async lookUpAll(): Promise<void> {
    const { db, bus } = this.deps;
    const roots = musicRoots(getSettings(db)).map((r) => r.path);
    let unanswered = 0;
    let done = 0;
    for (const { id } of listAlbums(db, roots)) {
      const album = getAlbum(db, id);
      if (!album || album.manual || album.ignored) continue;
      const tracks = tracksOfAlbum(db, id);
      const facts = this.facts(tracks.map(asFile));
      if (album.lookedUp === facts) continue;
      const provider = this.deps.provider();
      if (!provider?.music) return;
      const answered = await this.match(album, tracks, facts, provider);
      unanswered = answered ? 0 : unanswered + 1;
      // Without a network every further album would only wait for the same
      if (unanswered >= GIVE_UP) break;
      done++;
      this.tell();
    }
    if (done) bus.emit({ type: "library.updated" });
  }

  /** False: the source did not answer. */
  private async match(album: LibraryAlbumRow, tracks: LibraryTrackRow[], facts: string, provider: MetadataProvider): Promise<boolean> {
    const { db } = this.deps;
    const songs = songsOf(tracks.map(asFile));
    // One file of each song: a second copy says nothing about the album
    const files = songs.map((s) => s[0]!);
    // The key holds the ID that one of its folders or its tags named; a mixed album may hide it from a majority
    const named = album.key.startsWith("mb:") ? album.key.slice(3) : namedRelease(files);
    for (const file of files) {
      if (file.duration !== undefined || file.damaged) continue;
      file.duration = (await this.deps.probe?.(file.path))?.duration;
      const track = tracks.find((t) => t.path === file.path)!;
      if (file.duration !== undefined) updateTrack(db, track.id, { duration: file.duration });
    }
    const folder = albumFolder(files[0]!.path).folder;
    const inputs = files.map((file) => {
      const parsed = parsedMusic(file);
      return {
        key: file.path,
        file: file.path,
        parsed: {
          ...parsed,
          title: albumIdentity(files).title,
          ...(named ? { ids: { ...parsed.ids, musicbrainz: named } } : {}),
          music: { ...parsed.music!, folder, tags: { ...parsed.music!.tags, album: albumIdentity(files).title } },
        },
      };
    });
    let failed = false;
    const results = await matchAll(inputs, provider, {
      overrides: listOverrides(db),
      onError: (err, title) => {
        failed = true;
        this.deps.log.warn({ err, title }, "Metadata source did not answer");
      },
    });
    const all: MatchResult[] = [...results.values()];
    if (failed || all.some((r) => r.sourceFailed)) return false;
    const releases = new Map(all.flatMap((r) => (r.best && !r.alone ? [[r.best.id, r.best] as const] : [])));
    const release = releases.size === 1 && all.every((r) => r.best && !r.alone) ? [...releases.values()][0] : undefined;
    const confidence = Math.max(0, ...all.map((r) => r.confidence));
    // Without lengths or an ID the editions cannot be told apart, and a guess says nothing is missing
    const certain = Boolean(named) || files.some((f) => f.duration !== undefined);
    const sure = Boolean(release) && confidence >= AUTO_APPROVE && certain;
    if (sure) {
      const same = albumByRelease(db, release!.id, album.id);
      if (same) {
        this.merge(album, same);
        await this.recompute(same.id);
        return true;
      }
    }
    updateAlbum(db, album.id, {
      releaseId: sure ? release!.id : null,
      release: sure ? release! : null,
      sure,
      lookedUp: facts,
    });
    await this.recompute(album.id);
    return true;
  }
}

type Found = { path: string; size: number; mtime: Date };

/** The music files of one album folder and its disc folders, without what lies deeper; a folder that is gone has none. */
async function albumListing(folder: string): Promise<Found[]> {
  const found: Found[] = [];
  const list = async (dir: string, top: boolean) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT" || e.code === "ENOTDIR") return [];
      throw e;
    });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && top && isDiscFolder(entry.name)) await list(file, false);
      else if (entry.isFile() && isMainFile(file, "music")) {
        const stat = await fs.stat(file).catch(() => undefined);
        if (stat) found.push({ path: file, size: stat.size, mtime: stat.mtime });
      }
    }
  };
  await list(folder, true);
  return found;
}

/** Of the picture shown: the file in the folder, else the music file that holds one. */
async function coverVersion(coverFile: string | undefined, tracks: LibraryTrackRow[]): Promise<string> {
  const stat = coverFile ? await fs.lstat(coverFile).catch(() => undefined) : undefined;
  const held = tracks.find((t) => t.embedded);
  const of = stat ? [coverFile, stat.size, Math.floor(stat.mtimeMs)] : held ? [held.path, held.size, held.mtime] : undefined;
  return of ? createHash("sha1").update(of.join("|")).digest("hex").slice(0, 16) : "";
}

const RUNS = 1_000_000;
/** Negative: a scan of a music folder is no job, and the page tells the two apart by it. */
export const runRef = (folderId: number, run: number) => -(folderId * RUNS + (run % RUNS));

/** A picture of the album: `cover`, `folder` or `front` in its folders, the rule of the rename page. Links are not followed. */
async function coverOf(albums: string[], dirs: string[]): Promise<string | undefined> {
  const all = [...albums, ...dirs.filter((d) => !albums.includes(d) && isDiscFolder(path.basename(d)))];
  for (const dir of all) {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    const names = entries.filter((e) => e.isFile() && PICTURE.test(e.name)).map((e) => e.name);
    const best = ["cover", "folder", "front"].map((stem) => names.find((n) => n.toLowerCase().startsWith(`${stem}.`))).find(Boolean);
    if (best) return path.join(dir, best);
  }
  return undefined;
}
