import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { MediaCandidate, MusicProvider } from "@namarr/core";
import { allItems, type Db, listOverrides, openDatabase, setSettings } from "@namarr/db";
import { DemoMusicProvider, MusicOnlyProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

let dir: string;
let db: Db;
let jobs: JobService;
beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-pile-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: dir, name: "root", kind: "folder" }] });
  // Knows no track by these names: a folder of singles that finds nothing
  jobs = service(new DemoMusicProvider());
});
function service(music: MusicProvider) {
  return new JobService({
    db,
    bus: new EventBus(),
    provider: () => new MusicOnlyProvider(music),
    log: { info: () => {}, warn: () => {}, error: () => {} },
    notify: async () => {},
    probe: async (file) => ({ audio: [], duration: 100, tags: { artist: "X", title: path.basename(file, ".mp3") } }),
  });
}
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const SONGS = ["A Milli", "Got Money"];
/** Both singles are on this release, whose name has nothing of the folder's: the folder as a whole finds nothing. */
const RELEASE: MediaCandidate = {
  provider: "musicbrainz",
  id: "c3",
  kind: "album",
  title: "Zzz",
  artist: "X",
  trackCount: 12,
  tracks: Array.from({ length: 12 }, (_, i) => ({ disc: 1, position: i + 1, title: SONGS[i] ?? `Other ${i}`, lengthMs: 100000 })),
};
const onOneRelease: MusicProvider = {
  name: "musicbrainz",
  searchAlbum: async () => [],
  searchTrack: async () => [{ ...RELEASE, tracks: undefined }],
  album: async () => RELEASE,
};

describe("Bilder neben einem Ordner voller einzelner Titel", () => {
  it("cover.jpg bleibt liegen, auch wenn alle Titel auf demselben Release sind", async () => {
    jobs = service(onOneRelease);
    const source = path.join(dir, "singles");
    await fs.mkdir(source);
    for (const name of [...SONGS, "cover"]) await fs.writeFile(path.join(source, name === "cover" ? "cover.jpg" : `${name}.mp3`), name);
    const job = await jobs.create({
      paths: [source],
      config: {
        mode: "media",
        media: "music",
        preset: "jellyfin",
        action: "move",
        conflictPolicy: "skip",
        autoThreshold: 0.8,
        targets: { music: path.join(dir, "library") },
      },
    });
    await jobs.idle();
    const items = allItems(db, job.id);
    expect(items.map((i) => [i.state, i.matchJson?.alone, i.matchJson?.best?.id])).toEqual([
      ["ready", true, "c3"],
      ["ready", true, "c3"],
    ]);
    expect(items.flatMap((i) => i.companions)).toEqual([]);
    await jobs.executeNow(job.id, { action: "move" });
    expect(await fs.readdir(source)).toEqual(["cover.jpg"]);
  });
});

describe("Release von Hand für einen einzelnen Titel aus einem Ordner voller Titel", () => {
  it("gilt nur für diese Datei, die anderen behalten ihren Stand", async () => {
    const source = path.join(dir, "singles");
    await fs.mkdir(source);
    for (const name of ["Qqq", "Zzz"]) await fs.writeFile(path.join(source, `${name}.mp3`), name);
    const job = await jobs.create({
      paths: [source],
      config: { mode: "media", media: "music", preset: "jellyfin", action: "test", conflictPolicy: "skip", targets: { music: dir } },
    });
    await jobs.idle();
    const [first, second] = allItems(db, job.id);
    expect(second!.matchJson).toMatchObject({ alone: true });
    const release = (await new DemoMusicProvider().searchAlbum({ album: "First Light" }))[0]!;
    await jobs.updateItem(first!.id, { match: { id: release.id, kind: "album" } });
    await jobs.idle();
    const [one, two] = allItems(db, job.id);
    expect(one!.matchJson?.best?.id).toBe(release.id);
    expect(two!.matchJson?.best).toBeUndefined();
  });

  it("wird nicht gemerkt: der nächste Lauf im selben Ordner bleibt davon unberührt", async () => {
    const source = path.join(dir, "singles");
    await fs.mkdir(source);
    const run = async (names: string[]) => {
      for (const name of names) await fs.writeFile(path.join(source, `${name}.mp3`), name);
      const job = await jobs.create({
        paths: [source],
        config: { mode: "media", media: "music", preset: "jellyfin", action: "test", conflictPolicy: "skip", targets: { music: dir } },
      });
      await jobs.idle();
      return allItems(db, job.id);
    };
    const [first] = await run(["Qqq", "Zzz"]);
    const release = (await new DemoMusicProvider().searchAlbum({ album: "First Light" }))[0]!;
    await jobs.updateItem(first!.id, { match: { id: release.id, kind: "album" }, remember: true });
    await jobs.idle();
    expect(listOverrides(db)).toEqual([]);
    for (const name of ["Qqq", "Zzz"]) await fs.rm(path.join(source, `${name}.mp3`));
    expect((await run(["Www", "Yyy"])).map((i) => i.matchJson?.best)).toEqual([undefined, undefined]);
  });
});
