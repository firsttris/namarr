/** A music folder of real FLAC files with chosen tags, and a library service on it. */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type MediaCandidate, msg, type ProbeInfo } from "@namarr/core";
import { readHeader, type TagChange, writeTags } from "@namarr/core/tags";
import { type Db, openDatabase, setSettings } from "@namarr/db";
import { DemoMusicProvider, MusicOnlyProvider } from "@namarr/providers";
import { EventBus } from "~/server/events.server";
import { MusicLibrary } from "~/server/music-library.server";

const SOURCE = path.join(import.meta.dirname, "../../../packages/core/test/fixtures/tags/rich.flac");

export const RELEASE = "5f3a6d0c-1b52-4e0f-9a4e-0d6e8f4b1c01";
/** The tracklist of the demo catalog: title and length in seconds. */
export const TRACKS: [string, number][] = [
  ["Opening", 201],
  ["Morning Run", 187.5],
  ["Long Way Home", 243.2],
  ["Last Light", 312.8],
];

export type World = {
  tmp: string;
  music: string;
  db: Db;
  /** How often tags were read, and by which paths. */
  read: string[];
  /** The source answers only while this is true. */
  online: boolean;
  /** Lengths by path, as ffprobe would give them. */
  lengths: Map<string, number>;
  provider: DemoMusicProvider;
  /** Awaited while a file's tags are read. */
  onRead?: (file: string) => unknown;
  library: MusicLibrary;
  bus: EventBus;
  put: (relative: string, tags?: TagChange, seconds?: number) => Promise<string>;
  /** A track of the demo album, tagged the way a good rip is. */
  track: (folder: string, n: number, tags?: TagChange) => Promise<string>;
  scan: () => Promise<void>;
  cleanUp: () => Promise<void>;
};

export const goodTags = (n: number, extra: TagChange = {}): TagChange => ({
  album: "First Light",
  artist: ["The Sample Band"],
  albumArtist: ["The Sample Band"],
  title: TRACKS[n - 1]?.[0] ?? `Track ${n}`,
  track: n,
  date: "2019",
  releaseId: null,
  releaseGroupId: null,
  recordingId: null,
  releaseTrackId: null,
  artistIds: null,
  albumArtistIds: null,
  trackTotal: null,
  disc: null,
  discTotal: null,
  ...extra,
});

export async function world(releases: MediaCandidate[] = []): Promise<World> {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-music-")));
  const music = path.join(tmp, "music");
  await fs.mkdir(music);
  const db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: music, name: "music", kind: "music", default: true }] });
  const provider = new DemoMusicProvider();
  if (releases.length) {
    const demo = { search: provider.searchAlbum.bind(provider), album: provider.album.bind(provider) };
    provider.searchAlbum = async (q) => [...releases.map(({ tracks: _, ...r }) => r), ...(await demo.search(q))];
    provider.album = async (id) => releases.find((r) => r.id === id) ?? demo.album(id);
  }
  const state = { online: true };
  const lengths = new Map<string, number>();
  const read: string[] = [];
  const answered =
    <A extends unknown[], R>(ask: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      if (!state.online) throw new Error(msg("providers_musicbrainz_http", { status: 503 }));
      return ask(...args);
    };
  const source = {
    name: provider.name,
    searchAlbum: answered((q: Parameters<DemoMusicProvider["searchAlbum"]>[0]) => provider.searchAlbum(q)),
    searchTrack: answered(provider.searchTrack.bind(provider)),
    album: answered(provider.album.bind(provider)),
    findById: answered(provider.findById.bind(provider)),
  };
  const bus = new EventBus();
  const library = new MusicLibrary({
    db,
    bus,
    log: { info() {}, warn() {}, error() {} },
    provider: () => new MusicOnlyProvider(source),
    probe: async (file) => (lengths.has(file) ? ({ duration: lengths.get(file) } as ProbeInfo) : undefined),
    read: async (file) => {
      read.push(file);
      await world.onRead?.(file);
      return readHeader(file);
    },
  });
  const put = async (relative: string, tags: TagChange = {}, seconds?: number) => {
    const file = path.join(music, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.copyFile(SOURCE, file);
    await writeTags(file, tags);
    for (const name of await fs.readdir(path.dirname(file)))
      if (name.includes(".namarr-bak-")) await fs.rm(path.join(path.dirname(file), name));
    if (seconds) lengths.set(file, seconds);
    return file;
  };
  const world: World = {
    tmp,
    music,
    db,
    read,
    get online() {
      return state.online;
    },
    set online(on: boolean) {
      state.online = on;
    },
    lengths,
    provider,
    library,
    bus,
    put,
    track: (folder, n, tags = {}) =>
      put(`${folder}/0${n} - ${TRACKS[n - 1]?.[0] ?? `Track ${n}`}.flac`, goodTags(n, tags), TRACKS[n - 1]?.[1]),
    scan: async () => {
      library.start(music);
      await library.idle();
    },
    cleanUp: () => fs.rm(tmp, { recursive: true, force: true }),
  };
  return world;
}
