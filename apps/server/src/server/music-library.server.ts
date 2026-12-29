/**
 * The music library: the albums in the music folders. A scan only reads (tags and headers), only what is new or
 * changed, and drops only what is really gone. It runs beside the jobs, not in their queue, so that a large collection
 * keeps no film waiting; the releases are looked up after it, one album at a time.
 */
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
  type MatchResult,
  type MetadataProvider,
  type MusicFile,
  matchAll,
  namedRelease,
  type ProbeInfo,
  pacer,
  parsedMusic,
  resolveInRoots,
  scan,
  songsOf,
  wrongName,
} from "@namarr/core";
import { embeddedPicture, readTags, TagError } from "@namarr/core/tags";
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

type Deps = {
  db: Db;
  bus: EventBus;
  log: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
  /** The music source. */
  provider: () => MetadataProvider | undefined;
  /** Lengths of files; only asked of albums that are looked up. */
  probe?: (file: string) => Promise<ProbeInfo | undefined>;
  /** For tests. */
  readTags?: typeof readTags;
};

export type MusicScanState = { status: "pending" | "scanning"; done: number; total: number };

export type MusicRoot = { path: string; name: string };

export const musicRoots = (s: { folders: { path: string; name: string; kind: string }[] }): MusicRoot[] => [
  ...new Map(s.folders.filter((f) => f.kind === "music").map((f) => [f.path, { path: f.path, name: f.name }])).values(),
];

type Known = Pick<LibraryTrackRow, "id" | "path" | "size" | "mtime" | "tags" | "damaged" | "duration">;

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

  constructor(private readonly deps: Deps) {}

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
    do {
      await this.scans;
      await this.matching;
    } while (this.running.size || this.matching);
  }

  /** After a run or an undo moved or changed files: the folders they are in are read again. */
  touched(files: string[]): void {
    for (const root of musicRoots(getSettings(this.deps.db))) if (files.some((f) => isInside(f, root.path))) this.start(root.path);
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
    state.total = changed.size;
    const breathe = pacer();
    let added = 0;
    for (const [folder, files] of folders) {
      if (signal.aborted) return;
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
        state.done++;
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
        for (const unit of albumUnits(folder, current, real)) {
          const album = this.albumFor(unit, root);
          for (const member of unit.files) {
            const file = files.find((f) => f.path === member.path)!;
            const now = read.get(member.path);
            const before = known.get(member.path);
            if (!now) {
              updateTrack(db, before!.id, { albumId: album.id });
              continue;
            }
            if (!before) added++;
            upsertTrack(db, {
              albumId: album.id,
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
      this.deps.bus.emit({ type: "library.updated" });
    }
    deleteEmptyAlbums(db);
    // Covers come and go without a track changing, and the album format may be another one by now
    for (const album of listAlbums(db, [root])) {
      await this.recompute(album.id);
      await breathe();
    }
    updateMusicFolder(db, row.id, { scannedAt: new Date(), added, gone: gone.length, files: found.length, empty: false, error: null });
    this.deps.log.info({ folder: root, files: found.length, read: changed.size, added, gone: gone.length }, "Music folder read");
  }

  /** Tags and whether there is a picture inside; undefined: the file could not be opened. */
  private async read(file: string, size: number): Promise<Read | undefined> {
    const ext = formatOf(file);
    if (!size) return { tags: null, damaged: true, embedded: false };
    if (!TAGGED.has(ext)) return { tags: null, damaged: false, embedded: false };
    try {
      const { tags } = await (this.deps.readTags ?? readTags)(file);
      const embedded = Boolean(await embeddedPicture(file).catch(() => undefined));
      return { tags, damaged: false, embedded };
    } catch (e) {
      if (!(e instanceof TagError)) {
        this.deps.log.warn({ err: e, file }, "A music file could not be read");
        return undefined;
      }
      // "unsupported" is also a layout namarr does not write; only what is no music at all is damaged
      const damaged = e.code === "unreadable" || (e.code === "unsupported" && e.message.includes("no MP3, FLAC"));
      return { tags: null, damaged, embedded: false };
    }
  }

  private albumFor(unit: AlbumUnit, root: string): LibraryAlbumRow {
    const found = albumByKey(this.deps.db, unit.key);
    if (found) return found;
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
    updateAlbum(db, albumId, {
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
      embedded: tracks.some((t) => t.embedded),
      size: tracks.reduce((sum, t) => sum + t.size, 0),
      formats: [...new Set(tracks.map((t) => t.format))].sort(),
    });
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
      if (++done % 10 === 0) bus.emit({ type: "library.updated" });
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
        db.transaction(() => {
          for (const t of tracks) updateTrack(db, t.id, { albumId: same.id });
          updateAlbum(db, same.id, { aliases: [...new Set([...same.aliases, album.key, ...album.aliases])] });
          deleteAlbum(db, album.id);
        });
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

const RUNS = 1_000_000;
/** Negative: a scan of a music folder is no job, and the page tells the two apart by it. */
const runRef = (folderId: number, run: number) => -(folderId * RUNS + (run % RUNS));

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
