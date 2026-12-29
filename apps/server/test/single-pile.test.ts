import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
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
  const log = { info: () => {}, warn: () => {}, error: () => {} };
  jobs = new JobService({
    db,
    bus: new EventBus(),
    // Knows no track by these names: a folder of singles that finds nothing
    provider: () => new MusicOnlyProvider(new DemoMusicProvider()),
    log,
    notify: async () => {},
    probe: async (file) => ({ audio: [], duration: 100, tags: { artist: "X", title: path.basename(file, ".mp3") } }),
  });
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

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
