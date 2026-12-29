import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { MediaCandidate, MusicProvider, ProbeInfo } from "@namarr/core";
import { allItems, createWatchFolder, type Db, getJob, type JobConfig, openDatabase, setSettings } from "@namarr/db";
import { DemoMusicProvider, MusicOnlyProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

/** Files of these names lie on another drive; `full`: that drive has no room left. `after`: once it has moved. */
const disk = vi.hoisted(() => ({
  full: undefined as string | undefined,
  other: undefined as string | undefined,
  after: undefined as { name: string; run: () => unknown } | undefined,
  /** How often this folder was listed. */
  watched: "",
  reads: 0,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const mocked = {
    ...real,
    readdir: (dir: string, options?: object) => {
      if (dir === disk.watched) disk.reads++;
      return real.readdir(dir, options as never);
    },
    rename: async (from: string, to: string) => {
      if ([disk.full, disk.other].includes(path.basename(from))) throw Object.assign(new Error("EXDEV"), { code: "EXDEV" });
      await real.rename(from, to);
      if (disk.after?.name === path.basename(from)) disk.after.run();
    },
  };
  return { ...mocked, default: mocked };
});
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  const { Writable } = await import("node:stream");
  const mocked = {
    ...real,
    createWriteStream: (file: string, options?: object) => {
      if (!disk.full || !String(file).includes("/media/")) return real.createWriteStream(file, options);
      return new Writable({
        write: (_chunk, _encoding, done) => done(Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" })),
      });
    },
  };
  return { ...mocked, default: mocked };
});

const DOUBLE_ID = "7a1b2c3d-1111-2222-3333-444455556666";
const SINGLE_ID = "9b9b9b9b-1111-2222-3333-444455556666";
const TRACKS = ["01 - Opening", "02 - Morning Run", "03 - Long Way Home", "04 - Last Light"];
const SECONDS = [201, 187.5, 243.2, 312.8];
const DOUBLE: MediaCandidate = {
  provider: "musicbrainz",
  id: DOUBLE_ID,
  kind: "album",
  title: "Two Sides",
  artist: "The Sample Band",
  year: 2020,
  trackCount: 4,
  discCount: 2,
  ids: { musicbrainz: DOUBLE_ID },
  tracks: [
    { disc: 1, position: 1, title: "North", lengthMs: 100_000 },
    { disc: 1, position: 2, title: "East", lengthMs: 110_000 },
    { disc: 2, position: 1, title: "South", lengthMs: 120_000 },
    { disc: 2, position: 2, title: "West", lengthMs: 130_000 },
  ],
};

const SINGLE: MediaCandidate = {
  ...DOUBLE,
  id: SINGLE_ID,
  title: "One",
  year: 2021,
  trackCount: 1,
  discCount: 1,
  ids: { musicbrainz: SINGLE_ID },
  tracks: [{ disc: 1, position: 1, title: "North", lengthMs: 100_000 }],
};

class Music extends DemoMusicProvider implements MusicProvider {
  override async findById(ids: { musicbrainz?: string }) {
    if (ids.musicbrainz === SINGLE_ID) return SINGLE;
    return ids.musicbrainz === DOUBLE_ID ? DOUBLE : super.findById(ids);
  }
  override async album(id: string) {
    if (id === SINGLE_ID) return SINGLE;
    return id === DOUBLE_ID ? DOUBLE : super.album(id);
  }
}

let tmp: string;
let db: Db;
let jobs: JobService;
const p = (rel: string) => path.join(tmp, rel);
const ALBUM = "downloads/music/The Sample Band - First Light";
const TARGET = "media/music/The Sample Band/First Light (2019)";
const log = { info: () => {}, error: () => {} };

const exists = (rel: string) =>
  fs.access(p(rel)).then(
    () => true,
    () => false,
  );
const read = (rel: string) => fs.readFile(p(rel), "utf8");

async function touch(rel: string, content = rel) {
  await fs.mkdir(path.dirname(p(rel)), { recursive: true });
  await fs.writeFile(p(rel), content);
}

/** Every file below `rel`, to say that nothing is missing and nothing is left. */
async function tree(rel: string): Promise<string[]> {
  const found = await fs.readdir(p(rel), { recursive: true, withFileTypes: true }).catch(() => []);
  return found
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(p(rel), path.join(e.parentPath, e.name)))
    .sort();
}

const probe = async (file: string): Promise<ProbeInfo | undefined> => {
  const stem = path.basename(file, ".flac");
  const double = DOUBLE.tracks!.find((t) => stem.endsWith(t.title));
  if (double)
    return {
      audio: [{ codec: "flac" }],
      duration: double.lengthMs! / 1000,
      tags: { album: "Two Sides", artist: "The Sample Band", title: double.title, track: `${double.position}`, disc: `${double.disc}/2` },
    };
  const n = TRACKS.indexOf(stem);
  if (n < 0) return undefined;
  return {
    audio: [{ codec: "flac" }],
    duration: SECONDS[n],
    tags: { album: "First Light", artist: "The Sample Band", title: stem.slice(5), track: `${n + 1}/4` },
  };
};

const config = (extra: Partial<JobConfig> = {}): JobConfig => ({
  mode: "media",
  media: "music",
  preset: "jellyfin",
  action: "move",
  conflictPolicy: "skip",
  targets: { music: p("media/music") },
  ...extra,
});

async function album(dir = ALBUM, tracks = TRACKS) {
  for (const t of tracks) await touch(`${dir}/${t}.flac`);
}

async function analyse(paths = ["downloads/music"], extra: Partial<JobConfig> = {}) {
  const job = await jobs.create({ paths: paths.map(p), config: config(extra) });
  await jobs.idle();
  return job.id;
}

/** What the preview says will move besides the tracks, by where it lies now. */
const along = (jobId: number) =>
  allItems(db, jobId)
    .flatMap((i) => i.companions.map((c) => path.relative(p("downloads/music"), c.from)))
    .sort();

beforeEach(async () => {
  disk.full = disk.other = disk.after = undefined;
  disk.watched = "";
  disk.reads = 0;
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-extras-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new MusicOnlyProvider(new Music()),
    log,
    notify: vi.fn(async () => {}),
    probe,
  });
  await fs.mkdir(p("media/music"), { recursive: true });
  await fs.mkdir(p("downloads/music"), { recursive: true });
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

const EXTRAS = ["cover.jpg", "Scans/booklet 1.png", "booklet.pdf", "rip.log", "info.nfo", "notes.txt"];

describe("Begleitdateien eines Albums", () => {
  it("ein ganzes Album nimmt Bilder, Scans, Texte und Liedtexte mit, die Vorschau nennt alle, Rückgängig bringt alles zurück", async () => {
    await album();
    for (const f of EXTRAS) await touch(`${ALBUM}/${f}`);
    await touch(`${ALBUM}/01 - Opening.lrc`);
    await touch(`${ALBUM}/rarbg.txt`);
    const before = await tree(ALBUM);
    const job = await analyse();

    expect(along(job)).toEqual([...EXTRAS, "01 - Opening.lrc"].map((f) => `The Sample Band - First Light/${f}`).sort());
    expect(await tree("media/music")).toEqual([]);

    await jobs.executeNow(job);
    expect(await tree(TARGET)).toEqual([...TRACKS.map((t) => `${t}.flac`), ...EXTRAS, "01 - Opening.lrc"].sort());
    // Junk goes with the emptied folder, as before
    expect(await exists(ALBUM)).toBe(false);
    expect(await read(`${TARGET}/cover.jpg`)).toBe(`${ALBUM}/cover.jpg`);

    const result = await jobs.undo({ jobId: job });
    expect(result.failed).toEqual([]);
    expect(await tree(ALBUM)).toEqual(before.filter((f) => f !== "rarbg.txt"));
    expect(await tree("media/music")).toEqual([]);
  });

  it("Liedtexte heißen wie ihr Titel, Rip-Dateien bleiben unverändert und die Vorschau sagt es", async () => {
    await album();
    for (let n = 0; n < TRACKS.length; n++) await fs.rename(p(`${ALBUM}/${TRACKS[n]}.flac`), p(`${ALBUM}/0${n + 1}.flac`));
    jobs = new JobService({
      db,
      bus: new EventBus(),
      provider: () => new MusicOnlyProvider(new Music()),
      log,
      notify: vi.fn(async () => {}),
      probe: (file) => probe(path.join(path.dirname(file), `${TRACKS[Number(path.basename(file, ".flac")) - 1]}.flac`)),
    });
    await touch(`${ALBUM}/02.lrc`);
    await touch(`${ALBUM}/album.cue`, 'FILE "01.flac" WAVE');
    await touch(`${ALBUM}/album.m3u`, "01.flac\n");
    const job = await analyse();
    const reasons = allItems(db, job).flatMap((i) => i.reasons);
    expect(reasons.filter((r) => r.includes("jobs_reason_playlistNames"))).toHaveLength(1);

    await jobs.executeNow(job);
    expect(await exists(`${TARGET}/02 - Morning Run.lrc`)).toBe(true);
    expect(await read(`${TARGET}/album.cue`)).toBe('FILE "01.flac" WAVE');
    expect(await read(`${TARGET}/album.m3u`)).toBe("01.flac\n");
  });

  it("zwei CDs: Dateien darüber gehören zum Album, das Cover einer CD geht in ihren Ordner", async () => {
    const dir = `downloads/music/Two Sides [mbid-${DOUBLE_ID}]`;
    await album(`${dir}/CD1`, ["01 - North", "02 - East"]);
    await album(`${dir}/CD2`, ["01 - South", "02 - West"]);
    for (const f of ["cover.jpg", "CD1/cover.jpg", "CD2/cover.jpg"]) await touch(`${dir}/${f}`);
    const job = await analyse();
    await jobs.executeNow(job);
    const target = "media/music/The Sample Band/Two Sides (2020)";
    expect(await read(`${target}/cover.jpg`)).toBe(`${dir}/cover.jpg`);
    expect(await read(`${target}/Disc 1/cover.jpg`)).toBe(`${dir}/CD1/cover.jpg`);
    expect(await read(`${target}/Disc 2/cover.jpg`)).toBe(`${dir}/CD2/cover.jpg`);
    expect(await exists(dir)).toBe(false);
    await jobs.undo({ jobId: job });
    expect(await read(`${dir}/CD2/cover.jpg`)).toBe(`${dir}/CD2/cover.jpg`);
  });

  const COVERS = ["cover.jpg", "CD1/cover.jpg", "CD2/cover.jpg"];
  const TWO = `downloads/music/Two Sides [mbid-${DOUBLE_ID}]`;
  const TWO_TARGET = "media/music/The Sample Band/Two Sides (2020)";

  async function twoDiscs() {
    await album(`${TWO}/CD1`, ["01 - North", "02 - East"]);
    await album(`${TWO}/CD2`, ["01 - South", "02 - West"]);
    for (const f of COVERS) await touch(`${TWO}/${f}`);
  }

  /** The first cover is at the target, the others stayed, and none was put aside as replaced. */
  async function firstWon(jobId: number) {
    expect((await tree(TWO_TARGET)).filter((f) => f.includes("cover"))).toEqual(["cover.jpg"]);
    expect(await read(`${TWO_TARGET}/cover.jpg`)).toBe(`${TWO}/cover.jpg`);
    for (const f of COVERS.slice(1)) expect(await read(`${TWO}/${f}`)).toBe(`${TWO}/${f}`);
    expect(allItems(db, jobId).some((i) => i.error?.includes("cover.jpg"))).toBe(true);
  }

  it.each(["skip", "overwrite", "keep-better"] as const)(
    "zwei CDs in einen Ordner, Konfliktregel %s: das erste Cover gewinnt, die anderen bleiben",
    async (conflictPolicy) => {
      await twoDiscs();
      // Something for keep-better to replace, so that it would replace covers too
      if (conflictPolicy === "keep-better") await touch(`${TWO_TARGET}/101 - North.flac`, "x");
      const job = await analyse(["downloads/music"], { preset: "plex", conflictPolicy });
      await jobs.executeNow(job);
      await firstWon(job);
      await jobs.undo({ jobId: job });
      for (const f of COVERS) expect(await read(`${TWO}/${f}`)).toBe(`${TWO}/${f}`);
    },
  );

  it("zwei CDs in einen Ordner, Konfliktregel suffix: alle Cover kommen an", async () => {
    await twoDiscs();
    const job = await analyse(["downloads/music"], { preset: "plex", conflictPolicy: "suffix" });
    await jobs.executeNow(job);
    expect((await tree(TWO_TARGET)).filter((f) => f.includes("cover"))).toEqual(["cover (1).jpg", "cover (2).jpg", "cover.jpg"]);
  });

  it.each(["overwrite", "keep-better"] as const)(
    "auch ein späterer Lauf desselben Jobs ersetzt das Cover des Albums nicht (%s)",
    async (conflictPolicy) => {
      await twoDiscs();
      if (conflictPolicy === "keep-better") await touch(`${TWO_TARGET}/101 - North.flac`, "x");
      const job = await analyse(["downloads/music"], { preset: "plex", conflictPolicy });
      await jobs.executeNow(job);
      const west = allItems(db, job).find((i) => i.sourcePath.endsWith("02 - West.flac"))!;
      await jobs.undo({ jobId: job, itemIds: [west.id] });
      await jobs.recompute(job);
      expect(along(job).filter((f) => f.endsWith("cover.jpg")).length).toBeGreaterThan(0);
      await jobs.executeNow(job);
      await firstWon(job);
    },
  );

  it("die Vorschau liest den Albumordner nicht bei jeder Änderung neu, der Lauf schon", async () => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    const job = await analyse();
    disk.watched = p(ALBUM);
    await jobs.recompute(job, { preset: "plex" });
    await jobs.recompute(job, { preset: "jellyfin" });
    expect(disk.reads).toBe(0);
    await touch(`${ALBUM}/notes.txt`);
    await jobs.recompute(job, { preset: "jellyfin" });
    expect(along(job)).toEqual(["The Sample Band - First Light/cover.jpg"]);
    await jobs.executeNow(job);
    expect(disk.reads).toBeGreaterThan(0);
    expect(await exists(`${TARGET}/cover.jpg`)).toBe(true);
    expect(await exists(`${ALBUM}/notes.txt`)).toBe(true);
  });

  it.each([
    ["nach einer halben Minute", () => vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000)],
    [
      "nach geänderten Einstellungen",
      () =>
        setSettings(db, {
          folders: [
            { path: tmp, name: "a", kind: "folder" },
            { path: p("media"), name: "b", kind: "folder" },
          ],
        }),
    ],
  ])("%s liest die Vorschau neu", async (_name, change) => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    const job = await analyse();
    await touch(`${ALBUM}/notes.txt`);
    change();
    await jobs.recompute(job, { preset: "jellyfin" });
    vi.restoreAllMocks();
    expect(along(job)).toContain("The Sample Band - First Light/notes.txt");
  });

  it("ohne Änderung neu berechnen liest sofort neu", async () => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    const job = await analyse();
    await touch(`${ALBUM}/notes.txt`);
    await jobs.recompute(job);
    expect(along(job)).toContain("The Sample Band - First Light/notes.txt");
  });

  it.each(["skip", "keep-better", "overwrite", "suffix"] as const)("ein Cover am Ziel, Konfliktregel %s", async (conflictPolicy) => {
    await album();
    await touch(`${ALBUM}/cover.jpg`, "new");
    await touch(`${TARGET}/cover.jpg`, "old");
    const job = await analyse(["downloads/music"], { conflictPolicy });
    await jobs.executeNow(job);
    const files = await tree(TARGET);
    if (conflictPolicy === "overwrite") {
      expect(await read(`${TARGET}/cover.jpg`)).toBe("new");
      const backup = files.find((f) => f.startsWith("cover.jpg.namarr-bak-"))!;
      expect(await read(`${TARGET}/${backup}`)).toBe("old");
    } else {
      expect(await read(`${TARGET}/cover.jpg`)).toBe("old");
      if (conflictPolicy === "suffix") expect(await read(`${TARGET}/cover (1).jpg`)).toBe("new");
      else {
        expect(await read(`${ALBUM}/cover.jpg`)).toBe("new");
        expect(allItems(db, job).some((i) => i.error?.includes("cover.jpg"))).toBe(true);
      }
    }
    await jobs.undo({ jobId: job });
    expect(await read(`${ALBUM}/cover.jpg`)).toBe("new");
    expect(await read(`${TARGET}/cover.jpg`)).toBe("old");
  });

  it.each(["copy", "test"] as const)("Aktion %s: das Original bleibt", async (action) => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    const job = await analyse(["downloads/music"], { action });
    await jobs.executeNow(job);
    expect(await exists(`${ALBUM}/cover.jpg`)).toBe(true);
    expect(await exists(`${TARGET}/cover.jpg`)).toBe(action === "copy");
  });

  it("volle Platte auf dem anderen Laufwerk: das Cover bleibt, und es steht dabei", async () => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    const job = await analyse();
    disk.full = "cover.jpg";
    await jobs.executeNow(job);
    expect(await read(`${ALBUM}/cover.jpg`)).toBe(`${ALBUM}/cover.jpg`);
    expect(await tree(TARGET)).toEqual(TRACKS.map((t) => `${t}.flac`));
    expect(allItems(db, job).some((i) => i.error?.includes("cover.jpg"))).toBe(true);
  });

  it("ein Titel scheitert: die Albumdateien bleiben bei ihm, und gehen mit, wenn er durch ist", async () => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    const job = await analyse();
    await fs.rename(p(`${ALBUM}/03 - Long Way Home.flac`), p("away.flac"));
    await jobs.executeNow(job);
    expect(await exists(`${ALBUM}/cover.jpg`)).toBe(true);
    expect(await exists(`${TARGET}/cover.jpg`)).toBe(false);

    await fs.rename(p("away.flac"), p(`${ALBUM}/03 - Long Way Home.flac`));
    await jobs.recompute(job);
    expect(along(job)).toEqual(["The Sample Band - First Light/cover.jpg"]);
    await jobs.executeNow(job);
    expect(await exists(`${TARGET}/cover.jpg`)).toBe(true);
    await jobs.undo({ jobId: job });
    expect(await exists(`${ALBUM}/cover.jpg`)).toBe(true);
  });

  it("nur einige Titel von Hand gewählt: die Albumdateien bleiben, mit dem Rest gehen sie mit", async () => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    const job = await analyse();
    const [first, ...rest] = allItems(db, job);
    await jobs.executeNow(job, { itemIds: rest.map((i) => i.id) });
    expect(await exists(`${ALBUM}/cover.jpg`)).toBe(true);
    expect(along(job)).toEqual(["The Sample Band - First Light/cover.jpg"]);
    await jobs.executeNow(job, { itemIds: [first!.id] });
    expect(await exists(`${TARGET}/cover.jpg`)).toBe(true);
  });

  it("ein abgewählter Titel: nichts vom Album geht mit, wieder gewählt schon", async () => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    const job = await analyse();
    const last = allItems(db, job).at(-1)!;
    await jobs.updateItem(last.id, { excluded: true });
    expect(along(job)).toEqual([]);
    await jobs.executeNow(job);
    expect(await exists(`${ALBUM}/cover.jpg`)).toBe(true);
    expect(await exists(`${TARGET}/cover.jpg`)).toBe(false);
  });

  it("ein Titel, der nicht zum Album passt: nichts geht mit", async () => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    await touch(`${ALBUM}/interview.flac`);
    const job = await analyse();
    expect(along(job)).toEqual([]);
  });

  it.each([
    ["zwei Alben in einem Ordner", ["01 - Opening.flac", "02 - Morning Run.flac", `01 - North.flac`, "02 - East.flac"]],
    ["ein einzelner Titel", ["01 - Opening.flac"]],
  ])("%s: cover.jpg und folder.jpg bleiben", async (_name, tracks) => {
    for (const t of tracks) await touch(`downloads/music/mixed/${t}`);
    await touch("downloads/music/mixed/cover.jpg");
    await touch("downloads/music/mixed/folder.jpg");
    const job = await analyse();
    expect(along(job)).toEqual([]);
    await jobs.executeNow(job);
    expect(await exists("downloads/music/mixed/cover.jpg")).toBe(true);
    expect(await exists("downloads/music/mixed/folder.jpg")).toBe(true);
  });

  it.each([
    ["ein Video", "clip.mkv"],
    ["ein Archiv", "extras.zip"],
    ["ein Video im Unterordner", "Videos/clip.mkv"],
    ["ein unfertiger Download", "05 - Bonus.flac.part"],
  ])("%s im Albumordner: die Albumdateien bleiben", async (_name, file) => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    await touch(`${ALBUM}/${file}`);
    expect(along(await analyse([ALBUM]))).toEqual([]);
  });

  it("der Albumordner ist ein Ordner aus den Einstellungen: nichts geht mit", async () => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    setSettings(db, {
      folders: [
        { path: tmp, name: "root", kind: "folder" },
        { path: p(ALBUM), name: "album", kind: "folder" },
      ],
    });
    expect(along(await analyse())).toEqual([]);
  });

  it("ein verlinkter Unterordner und eine verlinkte Datei bleiben, wo sie sind", async () => {
    await album();
    await touch("elsewhere/private.jpg");
    await fs.symlink(p("elsewhere"), p(`${ALBUM}/Scans`));
    await fs.symlink(p("elsewhere/private.jpg"), p(`${ALBUM}/cover.jpg`));
    expect(along(await analyse())).toEqual([]);
  });

  it("flaches Format: nichts wird in die Bibliothek selbst gelegt", async () => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    const job = await analyse(["downloads/music"], { preset: undefined, template: { album: "{track} {title}" } });
    expect(along(job)).toEqual([]);
  });

  it("Watch-Folder: ein Album läuft mit seinem Cover durch", async () => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    const wf = createWatchFolder(db, {
      name: "Musik",
      path: p("downloads/music"),
      targets: { music: p("media/music") },
      options: { media: "music" },
    });
    const job = await jobs.create({ paths: [p(ALBUM)], config: config({ autoThreshold: 0.9 }), kind: "watch", watchFolderId: wf.id });
    await jobs.idle();
    expect(getJob(db, job.id)!.status).toBe("done");
    expect(await exists(`${TARGET}/cover.jpg`)).toBe(true);
  });

  it("Watch-Folder: ein Album, von dem erst ein Teil fertig ist, behält seine Dateien", async () => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    const wf = createWatchFolder(db, {
      name: "Musik",
      path: p("downloads/music"),
      targets: { music: p("media/music") },
      options: { media: "music" },
    });
    const files = TRACKS.slice(0, 2).map((t) => p(`${ALBUM}/${t}.flac`));
    await jobs.create({ paths: [p(ALBUM)], config: config({ autoThreshold: 0.5, files }), kind: "watch", watchFolderId: wf.id });
    await jobs.idle();
    expect(await exists(`${ALBUM}/cover.jpg`)).toBe(true);
    expect(await exists(`${TARGET}/cover.jpg`)).toBe(false);
  });

  it("ein Release mit nur einem Titel ist ein ganzes Album", async () => {
    await touch(`downloads/music/One [mbid-${SINGLE_ID}]/01 - North.flac`);
    await touch(`downloads/music/One [mbid-${SINGLE_ID}]/folder.jpg`);
    const job = await analyse();
    await jobs.executeNow(job);
    expect(await exists("media/music/The Sample Band/One (2021)/folder.jpg")).toBe(true);
  });

  it("Inbox: nach der Freigabe geht das Cover mit", async () => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    const job = await jobs.create({ paths: [p(ALBUM)], config: config({ alwaysReview: true }), kind: "watch" });
    await jobs.idle();
    expect(await exists(`${ALBUM}/cover.jpg`)).toBe(true);
    const ready = await jobs.approve(allItems(db, job.id).map((i) => i.id));
    await jobs.executeNow(job.id, { itemIds: ready.get(job.id) });
    expect(await exists(`${TARGET}/cover.jpg`)).toBe(true);
  });

  it("Abbruch mitten im Lauf: die Albumdateien bleiben, und der nächste Lauf nimmt sie mit", async () => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    const job = await analyse();
    disk.after = { name: "02 - Morning Run.flac", run: () => jobs.cancel(job) };
    await jobs.executeNow(job);
    expect(getJob(db, job)!.status).toBe("cancelled");
    expect(await exists(`${ALBUM}/cover.jpg`)).toBe(true);
    expect(await exists(`${TARGET}/cover.jpg`)).toBe(false);
    await jobs.recompute(job);
    await jobs.executeNow(job);
    expect(await exists(`${TARGET}/cover.jpg`)).toBe(true);
  });

  it("anderes Laufwerk: das Cover wird kopiert, erst dann verschwindet das Original", async () => {
    await album();
    await touch(`${ALBUM}/cover.jpg`);
    const job = await analyse();
    disk.other = "cover.jpg";
    await jobs.executeNow(job);
    expect(await read(`${TARGET}/cover.jpg`)).toBe(`${ALBUM}/cover.jpg`);
    expect(await exists(`${ALBUM}/cover.jpg`)).toBe(false);
  });
});
