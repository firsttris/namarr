import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { msg } from "@namarr/core/i18n";
import {
  allItems,
  createWatchFolder,
  type Db,
  getJob,
  type JobConfig,
  listInbox,
  openDatabase,
  type Settings,
  setSettings,
} from "@namarr/db";
import { DemoMusicProvider, MusicOnlyProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import type { JobSummary } from "~/server/notify.server";

const ALBUM_ID = "5f3a6d0c-1b52-4e0f-9a4e-0d6e8f4b1c01";
const TRACKS = [
  { file: "01 - Opening.flac", title: "Opening", seconds: 201 },
  { file: "02 - Morning Run.flac", title: "Morning Run", seconds: 187.5 },
  { file: "03 - Long Way Home.flac", title: "Long Way Home", seconds: 243.2 },
  { file: "04 - Last Light.flac", title: "Last Light", seconds: 312.8 },
];

let tmp: string;
let db: Db;
let jobs: JobService;
const incoming = () => path.join(tmp, "downloads/music");
const library = () => path.join(tmp, "media/music");
const albumDir = () => path.join(library(), "The Sample Band/First Light (2019)");
const log = { info: () => {}, error: () => {} };

const exists = (p: string) =>
  fs.access(p).then(
    () => true,
    () => false,
  );

async function touch(rel: string) {
  const full = path.join(tmp, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, rel);
}

/** Like ffprobe on real files: tags and length by file name. */
const probe = vi.fn(async (file: string) => {
  const track = TRACKS.find((t) => file.endsWith(t.file));
  if (!track) return undefined;
  const n = TRACKS.indexOf(track) + 1;
  return {
    audio: [{ codec: "flac" }],
    duration: track.seconds,
    tags: { album: "First Light", artist: "The Sample Band", title: track.title, track: `${n}/4` },
  };
});

const config = (extra: Partial<JobConfig> = {}): JobConfig => ({
  mode: "media",
  media: "music",
  preset: "jellyfin",
  action: "move",
  conflictPolicy: "skip",
  targets: { music: library() },
  ...extra,
});

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-music-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  const notify = vi.fn(async (_s: Settings, _summary: JobSummary) => {});
  jobs = new JobService({ db, bus: new EventBus(), provider: () => new MusicOnlyProvider(new DemoMusicProvider()), log, notify, probe });
  for (const t of TRACKS) await touch(`downloads/music/Sample Band - First Light/${t.file}`);
  await fs.mkdir(library(), { recursive: true });
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

describe("Musik-Job: Album wie ein Staffelpaket", () => {
  it("Vorschau, Umbenennen und Rückgängig", async () => {
    const job = await jobs.create({ paths: [incoming()], config: config({ action: "test" }) });
    await jobs.idle();
    const items = allItems(db, job.id);
    expect(items).toHaveLength(4);
    expect(items.every((i) => i.state === "ready")).toBe(true);
    const first = items.find((i) => i.sourcePath.endsWith("01 - Opening.flac"))!;
    expect(first.targetPath).toBe(path.join(albumDir(), "01 - Opening.flac"));
    expect((first.matchJson as { best: { kind: string; id: string } }).best).toMatchObject({ kind: "album", id: ALBUM_ID });

    // Test action: nothing happens
    await jobs.executeNow(job.id, { action: "test" });
    expect(await exists(albumDir())).toBe(false);

    await jobs.executeNow(job.id, { action: "move" });
    for (const t of TRACKS) expect(await exists(path.join(albumDir(), t.file))).toBe(true);
    expect(await exists(path.join(incoming(), "Sample Band - First Light"))).toBe(false);

    await jobs.undo({ jobId: job.id });
    for (const t of TRACKS) expect(await exists(path.join(incoming(), "Sample Band - First Light", t.file))).toBe(true);
    expect(await exists(path.join(library(), "The Sample Band"))).toBe(false);
  });

  it("ohne Tags und Laufzeiten: Ordnername allein reicht nicht für Automatik, sondern Prüfung", async () => {
    jobs = new JobService({
      db,
      bus: new EventBus(),
      provider: () => new MusicOnlyProvider(new DemoMusicProvider()),
      log,
      notify: vi.fn(async () => {}),
      probe: async () => undefined,
    });
    const wf = createWatchFolder(db, { name: "Musik", path: incoming(), targets: { music: library() }, options: { media: "music" } });
    const job = await jobs.create({
      paths: [incoming()],
      config: config({ autoThreshold: 0.9 }),
      kind: "watch",
      watchFolderId: wf.id,
    });
    await jobs.idle();
    expect(getJob(db, job.id)!.status).toBe("ready");
    expect(await exists(albumDir())).toBe(false);
    expect(listInbox(db)).toHaveLength(4);
  });

  it("MusicBrainz-ID im Ordnernamen: sicherer Treffer auch ohne Tags", async () => {
    await touch(`downloads/music2/Whatever [mbid-${ALBUM_ID}]/01 - Opening.flac`);
    jobs = new JobService({
      db,
      bus: new EventBus(),
      provider: () => new MusicOnlyProvider(new DemoMusicProvider()),
      log,
      notify: vi.fn(async () => {}),
      probe: async () => undefined,
    });
    const job = await jobs.create({
      paths: [path.join(tmp, "downloads/music2")],
      config: config({ autoThreshold: 0.9 }),
      kind: "watch",
    });
    await jobs.idle();
    expect(getJob(db, job.id)!.status).toBe("done");
    expect(await exists(path.join(albumDir(), "01 - Opening.flac"))).toBe(true);
  });

  it("Watch-Folder: sichere Alben laufen automatisch durch", async () => {
    const wf = createWatchFolder(db, { name: "Musik", path: incoming(), targets: { music: library() }, options: { media: "music" } });
    const job = await jobs.create({ paths: [incoming()], config: config({ autoThreshold: 0.9 }), kind: "watch", watchFolderId: wf.id });
    await jobs.idle();
    expect(getJob(db, job.id)!.status).toBe("done");
    for (const t of TRACKS) expect(await exists(path.join(albumDir(), t.file))).toBe(true);
    expect(listInbox(db)).toHaveLength(0);
  });

  it("Album manuell wählen: alle Titel des Ordners ziehen mit", async () => {
    jobs = new JobService({
      db,
      bus: new EventBus(),
      provider: () => new MusicOnlyProvider(new DemoMusicProvider()),
      log,
      notify: vi.fn(async () => {}),
      probe: async () => undefined,
    });
    const job = await jobs.create({ paths: [incoming()], config: config({ action: "test" }) });
    await jobs.idle();
    const [any] = allItems(db, job.id);
    await jobs.updateItem(any!.id, { match: { id: ALBUM_ID, kind: "album" }, approve: true });
    const items = allItems(db, job.id);
    expect(items.every((i) => (i.matchJson as { best?: { id: string } } | null)?.best?.id === ALBUM_ID)).toBe(true);
    expect(items.map((i) => i.targetPath).sort()).toEqual(TRACKS.map((t) => path.join(albumDir(), t.file)).sort());
    // Choosing the release decides for the whole album.
    expect(items.every((i) => i.state === "ready")).toBe(true);
  });

  it("Album manuell wählen mit eigenem Ziel für die gewählte Datei", async () => {
    const job = await jobs.create({ paths: [incoming()], config: config({ action: "test" }) });
    await jobs.idle();
    const first = allItems(db, job.id).find((i) => i.sourcePath.endsWith("01 - Opening.flac"))!;
    const own = path.join(library(), "Intro.flac");
    await jobs.updateItem(first.id, { match: { id: ALBUM_ID, kind: "album" }, targetPath: own, approve: true });
    expect(allItems(db, job.id).find((i) => i.id === first.id)!.targetPath).toBe(own);
  });

  it("ein Album lässt sich nur Musikdateien zuweisen", async () => {
    await touch("downloads/tv/Severance.S02E01.mkv");
    const job = await jobs.create({ paths: [path.join(tmp, "downloads/tv")], config: config({ media: undefined, action: "test" }) });
    await jobs.idle();
    const [video] = allItems(db, job.id);
    await expect(jobs.updateItem(video!.id, { match: { id: ALBUM_ID, kind: "album" } })).rejects.toThrow(msg("jobs_error_notMusic"));
  });
});
