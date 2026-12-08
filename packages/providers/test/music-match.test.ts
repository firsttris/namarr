import {
  groupInputs,
  type MatchResult,
  type MediaCandidate,
  type MetadataProvider,
  matchAll,
  overridePattern,
  type ProbeInfo,
  parseTrack,
} from "@namarr/core";
import { describe, expect, it } from "vitest";
import { AWESOME_MIX, musicbrainz, NEVERMIND_1996, WALL } from "./musicbrainz-fixtures.ts";

const NEVERMIND_2013 = "bcc627eb-1fc6-4b4c-a9d7-40161d3da800";
const NEVERMIND_2009 = "0fb1bdd3-1443-4569-943f-fc69c6424f99";
const NEVERMIND_30TH = "af67f638-b9ff-4b76-9135-f9588ccdd281";

/** A provider that only knows music: what a music job needs. Everything runs on recorded MusicBrainz answers. */
function withMusic() {
  const { provider: music, calls } = musicbrainz();
  const provider = { name: "test", music } as unknown as MetadataProvider;
  return { provider, calls, music };
}

type Make = {
  folder: string;
  tags?: { album?: string; artist?: string; albumArtist?: string; year?: number; compilation?: boolean; trackTotal?: boolean };
  /** Tag every file with title, number and disc. */
  tagTracks?: boolean;
  /** Name the file `01 - Title`. */
  nameTracks?: boolean;
  /** Put the discs of a multi-disc release in `CD n` folders. */
  discFolders?: boolean;
  durations?: boolean;
  loose?: boolean;
};

/** The files of a release as they would lie on disk, parsed like a job parses them. */
function filesOf(album: MediaCandidate, make: Make, only?: (t: NonNullable<MediaCandidate["tracks"]>[number]) => boolean) {
  const tracks = album.tracks!.filter((t) => only?.(t) ?? true);
  const multi = (album.discCount ?? 1) > 1;
  return tracks.map((t) => {
    const tags: Record<string, string> = {};
    if (make.tags?.album) tags.album = make.tags.album;
    if (make.tags?.artist) tags.artist = make.tags.artist;
    if (make.tags?.albumArtist) tags.album_artist = make.tags.albumArtist;
    if (make.tags?.year) tags.date = String(make.tags.year);
    if (make.tags?.compilation) tags.compilation = "1";
    if (make.tagTracks) {
      tags.title = t.title;
      tags.track = make.tags?.trackTotal ? `${t.position}/${album.tracks!.filter((o) => o.disc === t.disc).length}` : String(t.position);
      if (multi) tags.disc = String(t.disc);
    }
    const probe: ProbeInfo = { audio: [], duration: make.durations === false ? undefined : (t.lengthMs ?? 0) / 1000, tags };
    const name = make.nameTracks
      ? `${String(t.position).padStart(2, "0")} - ${t.title.replace(/[/:]/g, "_")}`
      : `Track ${t.disc}-${t.position}`;
    const dir = multi && make.discFolders ? `${make.folder}/CD ${t.disc}` : make.folder;
    const path = `/music/${dir}/${name}.flac`;
    return { key: path, parsed: parseTrack(path, { probe, loose: make.loose }) };
  });
}

const album = async (provider: ReturnType<typeof musicbrainz>["provider"], id: string) => provider.album(id);

const only = (results: Map<string, MatchResult>) => {
  const all = [...results.values()];
  const best = new Set(all.map((r) => r.best?.id));
  expect(best.size).toBe(1);
  return all;
};

describe("Alben zuordnen (aufgezeichnete MusicBrainz-Antworten)", () => {
  it("Mehr-CD-Album: Dateien in CD-Ordnern sind ein Album, jede Datei bekommt ihren Titel", async () => {
    const { provider, music } = withMusic();
    const wall = await album(music, WALL);
    const inputs = filesOf(wall, {
      folder: "Pink Floyd/The Wall",
      tags: { album: "The Wall", artist: "Pink Floyd" },
      tagTracks: true,
      nameTracks: true,
      discFolders: true,
    });
    const results = await matchAll(inputs, provider);
    const all = only(results);
    expect(all[0]!.best?.id).toBe(WALL);
    expect(all[0]!.confidence).toBeGreaterThanOrEqual(0.9);
    // Disc 2, track 1 is "Hey You": the disc folder must not make it track 1 of disc 1.
    const hey = results.get("/music/Pink Floyd/The Wall/CD 2/01 - Hey You.flac");
    expect(hey?.track).toMatchObject({ disc: 2, position: 1, title: "Hey You" });
    expect(all.filter((r) => r.extraTrack)).toHaveLength(0);
  });

  it("Mehr-CD-Album ohne Disc-Tags: Laufzeiten und Titel trennen die Titel mit gleicher Nummer", async () => {
    const { provider, music } = withMusic();
    const wall = await album(music, WALL);
    // One flat folder, `01 - …` twice, no disc tag at all.
    const inputs = filesOf(wall, { folder: "The Wall", tags: { album: "The Wall", artist: "Pink Floyd" }, nameTracks: true }).map((i) => ({
      ...i,
      key: i.key.replace("/music/The Wall/", "/music/The Wall/").replace(/\.flac$/, `-${Math.random().toString(36).slice(2)}.flac`),
    }));
    const results = await matchAll(inputs, provider);
    const all = only(results);
    expect(all[0]!.best?.id).toBe(WALL);
    const discs = new Set(all.map((r) => r.track?.disc));
    expect(discs).toEqual(new Set([1, 2]));
    expect(all.filter((r) => r.extraTrack)).toHaveLength(0);
  });

  it("Compilation: Various Artists, jede Datei mit eigenem Künstler", async () => {
    const { provider, music } = withMusic();
    const mix = await album(music, AWESOME_MIX);
    const inputs = filesOf(mix, {
      folder: "Various Artists/Awesome Mix Vol. 1",
      tags: { album: "Awesome Mix Vol. 1", albumArtist: "Various Artists" },
      tagTracks: true,
      nameTracks: true,
    }).map((i, n) => ({
      ...i,
      parsed: { ...i.parsed, music: { ...i.parsed.music!, tags: { ...i.parsed.music!.tags, artist: `Artist ${n}` } } },
    }));
    const results = await matchAll(inputs, provider);
    const all = only(results);
    expect(all[0]!.best).toMatchObject({ id: AWESOME_MIX, compilation: true, artist: "Various Artists" });
    expect(all[0]!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("Compilation ohne Flag und ohne Album-Künstler: viele verschiedene Künstler genügen", async () => {
    const { provider, music } = withMusic();
    const mix = await album(music, AWESOME_MIX);
    const inputs = filesOf(mix, { folder: "Awesome Mix Vol. 1", tags: { album: "Awesome Mix Vol. 1" }, tagTracks: true }).map((i, n) => ({
      ...i,
      parsed: { ...i.parsed, music: { ...i.parsed.music!, tags: { ...i.parsed.music!.tags, artist: `Artist ${n}` } } },
    }));
    const all = only(await matchAll(inputs, provider));
    expect(all[0]!.best?.id).toBe(AWESOME_MIX);
  });

  describe("dasselbe Album in mehreren Editionen: Titelzahl und Laufzeiten entscheiden", () => {
    const run = async (edition: string, years?: number) => {
      const { provider, music } = withMusic();
      const source = await album(music, edition);
      const inputs = filesOf(source, {
        folder: "Nirvana/Nevermind",
        tags: { album: "Nevermind", artist: "Nirvana", year: years },
        tagTracks: true,
        nameTracks: true,
      });
      return only(await matchAll(inputs, provider));
    };

    it("1996 und 2009 haben dieselben Titel, aber andere Laufzeiten", async () => {
      expect((await run(NEVERMIND_1996, 1996))[0]!.best?.id).toBe(NEVERMIND_1996);
      expect((await run(NEVERMIND_2009, 2009))[0]!.best?.id).toBe(NEVERMIND_2009);
    });

    it("2013 unterscheidet sich von 1996 nur in der Länge des letzten Titels", async () => {
      const results = await run(NEVERMIND_2013);
      expect(results[0]!.best?.id).toBe(NEVERMIND_2013);
    });

    it("die 30th-Anniversary-Ausgabe hat 28 Titel auf 2 CDs und wird nicht mit der einfachen verwechselt", async () => {
      const results = await run(NEVERMIND_30TH, 2021);
      expect(results[0]!.best?.id).toBe(NEVERMIND_30TH);
      expect(results[0]!.best?.discCount).toBe(2);
    });

    it("ohne Jahr entscheiden Titelzahl und Laufzeiten allein", async () => {
      expect((await run(NEVERMIND_30TH))[0]!.best?.id).toBe(NEVERMIND_30TH);
      expect((await run(NEVERMIND_2009))[0]!.best?.id).toBe(NEVERMIND_2009);
    });
  });

  it("Hidden Track als eigene Datei: sie bleibt im Album, gilt aber als unsicher", async () => {
    const { provider, music } = withMusic();
    const nevermind = await album(music, NEVERMIND_1996);
    const inputs = filesOf(nevermind, {
      folder: "Nevermind",
      tags: { album: "Nevermind", artist: "Nirvana", year: 1996 },
      tagTracks: true,
      nameTracks: true,
    });
    // The hidden track after twelve minutes of silence, as its own file.
    const hidden = parseTrack("/music/Nevermind/13 - Endless, Nameless.flac", {
      probe: {
        audio: [],
        duration: 403,
        tags: { album: "Nevermind", artist: "Nirvana", title: "Endless, Nameless", track: "13", date: "1996" },
      },
    });
    const results = await matchAll(
      [
        ...inputs.map((i, n) => (n === 11 ? { ...i, parsed: shortened(i.parsed, 840) } : i)),
        { key: "/music/Nevermind/13 - Endless, Nameless.flac", parsed: hidden },
      ],
      provider,
    );
    expect(results.get("/music/Nevermind/13 - Endless, Nameless.flac")).toMatchObject({
      best: { id: NEVERMIND_1996 },
      extraTrack: true,
      track: { position: 13, title: "Endless, Nameless" },
    });
    expect(results.get("/music/Nevermind/13 - Endless, Nameless.flac")!.confidence).toBeLessThanOrEqual(0.7);
    expect(results.get(inputs[0]!.key)).toMatchObject({ best: { id: NEVERMIND_1996 }, track: { position: 1 } });
    expect(results.get(inputs[0]!.key)!.confidence).toBeGreaterThan(0.7);
  });

  it("Hidden Track in der letzten Datei: die lange Laufzeit passt zur Ausgabe, die ihn dort einschließt", async () => {
    const { provider, music } = withMusic();
    const nevermind = await album(music, NEVERMIND_1996);
    const inputs = filesOf(nevermind, {
      folder: "Nevermind",
      tags: { album: "Nevermind", artist: "Nirvana" },
      tagTracks: true,
      nameTracks: true,
    });
    const all = only(await matchAll(inputs, provider));
    // 1235160 ms for "Something in the Way": only the 1996 pressing is that long.
    expect(all[0]!.best?.id).toBe(NEVERMIND_1996);
  });

  it("Dateien ganz ohne Tags: Ordner- und Dateinamen mit den Laufzeiten reichen", async () => {
    const { provider, music } = withMusic();
    const nevermind = await album(music, NEVERMIND_1996);
    const inputs = filesOf(nevermind, { folder: "Nirvana - Nevermind (1996) [FLAC]", nameTracks: true });
    expect(inputs[0]!.parsed.music!.tags).toEqual({
      compilation: undefined,
      album: undefined,
      albumArtist: undefined,
      artist: undefined,
      disc: undefined,
      discTotal: undefined,
      title: undefined,
      track: undefined,
      trackTotal: undefined,
      year: undefined,
    });
    const all = only(await matchAll(inputs, provider));
    expect(all[0]!.best?.id).toBe(NEVERMIND_1996);
    expect(all[0]!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("Dateien ohne Tags und ohne Laufzeit (ffprobe fehlt): nur ein Vorschlag, nie automatisch", async () => {
    const { provider, music } = withMusic();
    const nevermind = await album(music, NEVERMIND_1996);
    const inputs = filesOf(nevermind, { folder: "Nirvana - Nevermind (1996)", nameTracks: true, durations: false });
    const all = only(await matchAll(inputs, provider));
    expect(all[0]!.best?.id).toBe(NEVERMIND_1996);
    expect(all[0]!.confidence).toBeLessThan(0.9);
  });

  it("Dateien ohne Tags, ohne brauchbare Namen: kein Treffer, die Datei landet in der Inbox", async () => {
    const { provider, music, calls } = withMusic();
    const nevermind = await album(music, NEVERMIND_1996);
    const before = calls.length;
    const inputs = filesOf(nevermind, { folder: "", durations: true });
    const results = await matchAll(inputs, provider);
    expect([...results.values()].every((r) => !r.best && r.confidence === 0)).toBe(true);
    expect(calls.length).toBe(before); // nothing worth searching for
  });

  it("MusicBrainz-ID im Ordnernamen: direkt dieses Release, ohne Suche", async () => {
    const { provider, music, calls } = withMusic();
    const wall = await album(music, WALL);
    const before = calls.length;
    const inputs = filesOf(wall, { folder: `Pink Floyd - The Wall [mbid-${WALL}]`, nameTracks: true, discFolders: true });
    const results = await matchAll(inputs, provider);
    const all = only(results);
    expect(all[0]!.confidence).toBe(1);
    expect(all[0]!.best?.id).toBe(WALL);
    expect(calls.slice(before).filter((c) => c.url.includes("/release?"))).toHaveLength(0);
  });

  it("ein einzelner Titel ohne Albumordner ist ein Release für sich", async () => {
    const { provider, music } = withMusic();
    const nevermind = await album(music, NEVERMIND_1996);
    const inputs = filesOf(
      nevermind,
      { folder: "Nevermind", tags: { album: "Nevermind", artist: "Nirvana", year: 1996 }, tagTracks: true, nameTracks: true },
      (t) => t.position <= 2,
    ).map((i) => ({ ...i, parsed: { ...i.parsed, music: { ...i.parsed.music!, loose: true } } }));
    const results = await matchAll(inputs, provider);
    // Two loose files are two releases, each found on its own.
    expect(results.get(inputs[0]!.key)?.track).toMatchObject({ position: 1 });
    expect(results.get(inputs[1]!.key)?.track).toMatchObject({ position: 2 });
    expect(results.get(inputs[0]!.key)?.best?.id).toBeTruthy();
  });

  it("gelernte Entscheidung: das gewählte Release gilt ohne Suche", async () => {
    const { provider, music, calls } = withMusic();
    const nevermind = await album(music, NEVERMIND_2013);
    const inputs = filesOf(nevermind, { folder: "Nevermind", tags: { album: "Nevermind", artist: "Nirvana" }, nameTracks: true });
    const results = await matchAll(inputs, provider, {
      overrides: [{ pattern: "Nirvana - Nevermind", provider: "musicbrainz", externalId: NEVERMIND_2013 }],
    });
    const all = only(results);
    expect(all[0]!.best?.id).toBe(NEVERMIND_2013);
    expect(all[0]!.confidence).toBe(1);
    expect(calls.filter((c) => c.url.includes("/release?"))).toHaveLength(0);
  });

  it("gelernte Entscheidung gilt nur für denselben Künstler", async () => {
    const parsed = parseTrack("/music/Greatest Hits/01 - Intro.flac", {
      probe: { audio: [], tags: { album: "Greatest Hits", artist: "Queen", track: "1" } },
    });
    expect(overridePattern(parsed)).toBe("Queen - Greatest Hits");
    const other = parseTrack("/music/Greatest Hits/01 - Intro.flac", {
      probe: { audio: [], tags: { album: "Greatest Hits", album_artist: "ABBA", artist: "ABBA", track: "1" } },
    });
    expect(overridePattern(other)).toBe("ABBA - Greatest Hits");
  });

  it("ohne Musikquelle: Hinweis statt Absturz", async () => {
    const inputs = [{ key: "a", parsed: parseTrack("/music/A/01.flac") }];
    const results = await matchAll(inputs, { name: "x" } as unknown as MetadataProvider);
    expect(results.get("a")?.best).toBeUndefined();
    expect(results.get("a")?.confidence).toBe(0);
  });
});

/** The same file with another length, for a track that was cut. */
function shortened(parsed: ReturnType<typeof parseTrack>, seconds: number) {
  return { ...parsed, music: { ...parsed.music!, duration: seconds } };
}

describe("Gruppen: ein Ordner, mehrere Alben", () => {
  const track = (file: string, album?: string) => ({
    key: file,
    parsed: parseTrack(file, { probe: { audio: [], tags: { ...(album ? { album } : {}), artist: "X", title: file } } }),
  });

  it("Singles verschiedener Alben im selben Ordner sind getrennte Releases", () => {
    const groups = groupInputs([track("/m/singles/a.mp3", "One"), track("/m/singles/b.mp3", "Two"), track("/m/singles/c.mp3", "One")]);
    expect(groups.map((g) => g.items.map((i) => i.key))).toEqual([["/m/singles/a.mp3", "/m/singles/c.mp3"], ["/m/singles/b.mp3"]]);
  });

  it("ein Titel ohne Album-Tag gehört zum Album des Ordners", () => {
    const groups = groupInputs([track("/m/Album/01.mp3", "One"), track("/m/Album/02.mp3"), track("/m/Album/03.mp3", "One")]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.items).toHaveLength(3);
  });
});
