import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  albumFacts,
  assignRows,
  durationScore,
  groupInputs,
  type MusicProvider,
  matchAlbum,
  pairScore,
  parseAlbumFolder,
  parseTrack,
  parseTrackName,
  plainAlbumTitle,
  scan,
  tagsFromProbe,
} from "../src/index.ts";

describe("Namen von Musikdateien", () => {
  it("Titelnummer, Disc und Künstler aus dem Dateinamen", () => {
    expect(parseTrackName("01 - In the Flesh?")).toEqual({ track: 1, title: "In the Flesh?", artist: undefined });
    expect(parseTrackName("03. Time")).toMatchObject({ track: 3, title: "Time" });
    expect(parseTrackName("2-05 Hey You")).toMatchObject({ disc: 2, track: 5, title: "Hey You" });
    expect(parseTrackName("Pink Floyd - 04 - Money")).toMatchObject({ artist: "Pink Floyd", track: 4, title: "Money" });
    expect(parseTrackName("Pink Floyd - Money")).toMatchObject({ artist: "Pink Floyd", title: "Money" });
    expect(parseTrackName("1999")).toMatchObject({ title: undefined });
  });

  it("Dateien ohne Titel heißen oft nur Track 03", () => {
    expect(parseTrackName("Track 03").title).toBeUndefined();
    expect(parseTrackName("Audio Track 3").title).toBeUndefined();
    expect(parseTrackName("Unknown").title).toBeUndefined();
  });

  it("Ordnernamen: Künstler, Album, Jahr, ohne Qualitätsangaben und ID", () => {
    expect(parseAlbumFolder("Pink Floyd - The Wall (1979) [FLAC]")).toEqual({ artist: "Pink Floyd", album: "The Wall", year: 1979 });
    expect(parseAlbumFolder("Nevermind [mbid-9dce399d-3ec7-34a4-97d0-b4bac54e5f08]")).toEqual({ album: "Nevermind", year: undefined });
    expect(parseAlbumFolder("(1991) Nirvana - Nevermind")).toMatchObject({ artist: "Nirvana", album: "Nevermind", year: 1991 });
    expect(parseAlbumFolder("Music")).toEqual({ year: undefined });
  });

  it("Tags aus ffprobe in den verschiedenen Schreibweisen", () => {
    expect(
      tagsFromProbe({
        audio: [],
        tags: {
          album: "The Wall",
          artist: "Pink Floyd",
          album_artist: "Pink Floyd",
          title: "Hey You",
          track: "1/13",
          disc: "2/2",
          date: "1979-11-30",
          compilation: "0",
        },
      }),
    ).toEqual({
      album: "The Wall",
      artist: "Pink Floyd",
      albumArtist: "Pink Floyd",
      title: "Hey You",
      track: 1,
      trackTotal: 13,
      disc: 2,
      discTotal: 2,
      year: 1979,
      compilation: false,
    });
    expect(tagsFromProbe({ audio: [], tags: { tracknumber: "7", tracktotal: "12", albumartist: "VA", tcmp: "1" } })).toMatchObject({
      track: 7,
      trackTotal: 12,
      albumArtist: "VA",
      compilation: true,
    });
    expect(tagsFromProbe(undefined).album).toBeUndefined();
  });
});

describe("Namen mit Zahlen und Künstlerordner", () => {
  it("das Jahr vor dem Album", () => {
    expect(parseAlbumFolder("1979 - The Wall")).toMatchObject({ album: "The Wall", year: 1979 });
    expect(parseAlbumFolder("2014. Album")).toMatchObject({ album: "Album", year: 2014 });
    expect(parseAlbumFolder("Pink Floyd - 1979 - The Wall")).toMatchObject({ artist: "Pink Floyd", album: "The Wall", year: 1979 });
    expect(parseAlbumFolder("Taylor Swift - 1989")).toMatchObject({ artist: "Taylor Swift", album: "1989" });
  });

  it("Zahlen im Titel sind weder Künstler noch Titelnummer noch Disc", () => {
    expect(parseTrackName("01 - 99 Luftballons")).toMatchObject({ track: 1, title: "99 Luftballons", artist: undefined });
    expect(parseTrackName("Nena - 99 Luftballons")).toMatchObject({ artist: "Nena", title: "99 Luftballons" });
    expect(parseTrackName("Nena - 99 Luftballons").track).toBeUndefined();
    expect(parseTrackName("07. 50 Ways to Leave Your Lover")).toMatchObject({ track: 7, title: "50 Ways to Leave Your Lover" });
    expect(parseTrackName("07. 50 Ways to Leave Your Lover").disc).toBeUndefined();
    expect(parseTrackName("1-05 1979")).toMatchObject({ disc: 1, track: 5, title: "1979" });
  });

  it("der Ordner über dem Album nennt den Künstler, wenn es sonst niemand tut", () => {
    const facts = (file: string) => albumFacts([{ key: file, music: parseTrack(file).music! }]);
    expect(facts("/musik/Pink Floyd/The Wall (1979)/01 - Hey You.mp3")).toMatchObject({ artist: "Pink Floyd", artistGuessed: true });
    expect(facts("/musik/The Wall (1979)/01 - Hey You.mp3").artist).toBeUndefined();
    const named = facts("/musik/Sammlung/Pink Floyd - The Wall/01 - Hey You.mp3");
    expect(named.artist).toBe("Pink Floyd");
    expect(named.artistGuessed).toBeUndefined();
  });

  it("war der Ordner kein Künstler, wird nach dem Album allein gesucht", async () => {
    const queries: (string | undefined)[] = [];
    const music = {
      name: "musicbrainz",
      searchAlbum: async (q: { artist?: string }) => {
        queries.push(q.artist);
        return [];
      },
      searchTrack: async () => [],
    } as unknown as MusicProvider;
    const file = "/data/Fürs Auto/The Wall (1979)/01 - Hey You.mp3";
    await matchAlbum([{ key: file, music: parseTrack(file).music! }], music);
    expect(queries).toEqual(["Fürs Auto", undefined]);
  });
});

describe("Album als Einheit", () => {
  const input = (path: string, loose = false, tags: Record<string, string> = {}) => ({
    key: path,
    parsed: parseTrack(path, { loose, probe: { audio: [], tags } }),
  });

  it("CD-Ordner gehören zum Album darüber, lose Dateien sind je ein Release", () => {
    const groups = groupInputs([
      input("/m/The Wall/CD 1/01 - In the Flesh.flac"),
      input("/m/The Wall/CD 2/01 - Hey You.flac"),
      input("/m/Abbey Road/01 - Come Together.flac"),
      input("/m/single.mp3", true),
      input("/m/other.mp3", true),
    ]);
    expect(groups.map((g) => [g.kind, g.items.length])).toEqual([
      ["album", 2],
      ["album", 1],
      ["album", 1],
      ["album", 1],
    ]);
  });

  it("die Tags gewinnen vor dem Ordnernamen, Disc-Ordner liefern die Disc", () => {
    const a = parseTrack("/m/Pink Floyd - The Wall/CD 2/05 - Comfortably Numb.flac", {
      probe: { audio: [], tags: { album: "The Wall (Remaster)" } },
    });
    expect(a.title).toBe("The Wall (Remaster)");
    expect(a.music?.names).toMatchObject({
      album: "Pink Floyd - The Wall".replace("Pink Floyd - ", ""),
      artist: "Pink Floyd",
      disc: 2,
      track: 5,
    });
    expect(a.music?.folder).toBe("/m/Pink Floyd - The Wall");
  });

  it("Compilation: Album-Künstler Various Artists, das Flag oder viele Künstler", () => {
    const file = (artist: string, tags: Record<string, string> = {}) => ({
      key: artist,
      music: parseTrack("/m/x/1.flac", { probe: { audio: [], tags: { artist, album: "Hits", ...tags } } }).music!,
    });
    const same = [file("A"), file("A"), file("A"), file("A")];
    expect(albumFacts(same)).toMatchObject({ compilation: false, artist: "A" });
    expect(albumFacts([file("A"), file("B"), file("C"), file("D")])).toMatchObject({ compilation: true, artist: undefined });
    expect(albumFacts([file("A", { album_artist: "Various Artists" }), file("B", { album_artist: "Various Artists" })])).toMatchObject({
      compilation: true,
    });
    expect(albumFacts([file("A", { compilation: "1" })])).toMatchObject({ compilation: true });
  });

  it("Edition im Titel zählt beim Vergleich nicht", () => {
    expect(plainAlbumTitle("Nevermind (Remastered)")).toBe("Nevermind");
    expect(plainAlbumTitle("The Wall [Disc 1]")).toBe("The Wall");
    expect(plainAlbumTitle("Greatest Hits (Live)")).toBe("Greatest Hits (Live)");
  });
});

describe("Laufzeiten und Zuordnung", () => {
  it("Laufzeiten innerhalb weniger Sekunden passen, Abweichungen von einer halben Minute nicht", () => {
    expect(durationScore(301.1, 301106)).toBe(1);
    expect(durationScore(302.4, 301106)).toBe(1);
    expect(durationScore(310, 301106)).toBeLessThan(0.2);
    expect(durationScore(330, 301106)).toBe(0);
  });

  it("pairScore nutzt, was da ist: nur Dauer, nur Titel, nur Nummer, nichts", () => {
    const track = { disc: 1, position: 3, title: "Time", lengthMs: 400000 };
    const music = (p: Partial<ReturnType<typeof parseTrack>["music"] & object>) => ({ folder: "/x", tags: {}, names: {}, ...p });
    expect(pairScore(music({ duration: 400 }), track)).toBe(1);
    expect(pairScore(music({ names: { title: "Time" } }), track)).toBeGreaterThan(0.95);
    expect(pairScore(music({ names: { track: 3 } }), track)).toBe(1);
    expect(pairScore(music({ names: { track: 4 } }), track)).toBe(0);
    expect(pairScore(music({ tags: { track: 3, disc: 2 } }), track)).toBe(0);
    expect(pairScore(music({}), track)).toBeUndefined();
  });

  it("assignRows findet die günstigste Zuordnung, auch wenn die Reihenfolge verdreht ist", () => {
    expect(
      assignRows([
        [4, 1, 3],
        [2, 0, 5],
        [3, 2, 2],
      ]),
    ).toEqual([1, 0, 2]);
    expect(assignRows([[5, 1, 9]])).toEqual([1]);
  });
});

async function tmpTree(files: Record<string, string>) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-music-")));
  for (const [rel, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), content);
  }
  return dir;
}

describe("Musikordner scannen", () => {
  it("nimmt Audiodateien statt Videos, Texte (.lrc) hängen am Titel, das Cover bleibt übrig", async () => {
    const dir = await tmpTree({
      "Album/01 - A.flac": "x",
      "Album/01 - A.lrc": "x",
      "Album/02 - B.mp3": "x",
      "Album/cover.jpg": "x",
      "Album/clip.mkv": "x",
    });
    const { files, orphans } = await scan(dir, { media: "music" });
    expect(files.map((f) => f.relative)).toEqual(["Album/01 - A.flac", "Album/02 - B.mp3"]);
    expect(files[0]!.companions.map((c) => c.suffix)).toEqual([".lrc"]);
    expect(orphans.map((o) => o.split("/").at(-1))).toEqual(["cover.jpg"]);
  });
});
