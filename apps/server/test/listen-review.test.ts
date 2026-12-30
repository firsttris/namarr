import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { MediaCandidate, MusicProvider } from "@namarr/core";
import { allItems, createWatchFolder, type Db, getJob, listInbox, openDatabase, setSettings } from "@namarr/db";
import { MusicOnlyProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localizeIn } from "~/lib/i18n";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

const KEYS = { acoustidApiKey: "app-key", acoustidUserKey: "user-key" };
const RELEASE: MediaCandidate = {
  provider: "musicbrainz",
  id: "c3",
  kind: "album",
  title: "Tha Carter III",
  artist: "Lil Wayne",
  trackCount: 1,
  tracks: [{ disc: 1, position: 1, title: "A Milli", lengthMs: 200_000, recordingId: "rec" }],
};
let music: MusicProvider = {
  name: "musicbrainz",
  searchAlbum: async () => [],
  searchTrack: async () => [],
  album: async () => RELEASE,
  releasesOf: async () => [{ ...RELEASE, tracks: undefined }],
};

let dir: string;
let db: Db;
let asked: string[];
let errors: unknown[];
beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-listen-")));
  await fs.mkdir(path.join(dir, "in"));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: dir, name: "root", kind: "folder" }], ...KEYS });
  asked = [];
  errors = [];
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

type Answer = { recordingId: string; score: number }[] | undefined;

async function run(files: string[], identify: (file: string) => Promise<Answer>, watch = false) {
  for (const name of files) {
    await fs.mkdir(path.dirname(path.join(dir, "in", name)), { recursive: true });
    await fs.writeFile(path.join(dir, "in", name), name);
  }
  const jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new MusicOnlyProvider(music),
    log: { info: () => {}, error: (o) => void errors.push(o) },
    notify: async () => {},
    probe: async () => ({ audio: [], duration: 200, tags: {} }),
    acoustId: (access) => {
      expect(access).toMatchObject({ apiKey: "app-key", userKey: "user-key" });
      return {
        identify: async (file) => {
          asked.push(path.basename(file));
          return identify(file);
        },
      };
    },
  });
  const target = path.join(dir, "library");
  const folder = watch && createWatchFolder(db, { name: "Musik", path: path.join(dir, "in"), targets: { music: target }, options: {} });
  const job = await jobs.create({
    paths: [path.join(dir, "in")],
    config: { mode: "media", media: "music", preset: "jellyfin", action: "move", conflictPolicy: "skip", targets: { music: target } },
    ...(folder ? { kind: "watch" as const, watchFolderId: folder.id } : {}),
  });
  await jobs.idle();
  return { jobs, job: getJob(db, job.id)!, items: allItems(db, job.id) };
}

const found = async (): Promise<Answer> => [{ recordingId: "rec", score: 0.98 }];

describe("AcoustID: Release von Hand und Posteingang", () => {
  it("ein von Hand gewähltes Release mit derselben Aufnahme behält den am Klang erkannten Titel", async () => {
    const other: MediaCandidate = {
      ...RELEASE,
      id: "hits",
      title: "Hits 2008",
      trackCount: 2,
      tracks: [
        { disc: 1, position: 1, title: "Another Song", lengthMs: 200_000, recordingId: "rec-other" },
        { disc: 1, position: 2, title: "A Milli", lengthMs: 201_000, recordingId: "rec" },
      ],
    };
    const releases = [RELEASE, other];
    music = {
      ...music,
      album: async (id) => releases.find((r) => r.id === id)!,
      releasesOf: async () => releases.map((r) => ({ ...r, tracks: undefined })),
    };
    const { jobs, items } = await run(["a/qqq.mp3"], found);
    expect(items[0]!.matchJson).toMatchObject({
      best: { id: "c3" },
      track: { title: "A Milli" },
      alternatives: [{ candidate: { id: "hits" } }],
    });
    await jobs.updateItem(items[0]!.id, { match: { id: "hits", kind: "album" } });
    const [after] = allItems(db, items[0]!.jobId);
    expect(after!.matchJson).toMatchObject({ best: { id: "hits" }, track: { title: "A Milli" } });
  });

  it("der Posteingang nennt den Grund zum Warten, nicht die Bestätigung durch AcoustID", async () => {
    const release = { ...RELEASE, tracks: [{ ...RELEASE.tracks![0]!, title: "A Milli", lengthMs: 204_000 }] };
    music = { ...music, searchTrack: async () => [{ ...release, tracks: undefined }], album: async () => release };
    const name = "a/Lil Wayne - A Milli.mp3";
    setSettings(db, { acoustidApiKey: undefined });
    await run([name], found, true);
    const without = localizeIn(listInbox(db)[0]!.reason, "de");
    db = openDatabase(":memory:");
    setSettings(db, { folders: [{ path: dir, name: "root", kind: "folder" }], ...KEYS });
    await run([name], found, true);
    expect(asked).toHaveLength(1);
    expect(localizeIn(listInbox(db)[0]!.reason, "de")).toBe(without);
  });

  it("der Posteingang nennt zwei Dateien mit demselben Ziel als Grund, nicht die Bestätigung durch AcoustID", async () => {
    const release = { ...RELEASE, tracks: [{ ...RELEASE.tracks![0]!, lengthMs: 204_000 }] };
    music = { ...music, searchTrack: async () => [{ ...release, tracks: undefined }], album: async () => release };
    const names = ["a/Lil Wayne - A Milli.mp3", "the/Lil Wayne - A Milli.mp3"];
    setSettings(db, { acoustidApiKey: undefined });
    await run(names, found, true);
    const without = listInbox(db).map((e) => localizeIn(e.reason, "de"));
    db = openDatabase(":memory:");
    setSettings(db, { folders: [{ path: dir, name: "root", kind: "folder" }], ...KEYS });
    await run(names, found, true);
    expect(asked).toHaveLength(2);
    expect(listInbox(db).map((e) => localizeIn(e.reason, "de"))).toEqual(without);
  });
});
