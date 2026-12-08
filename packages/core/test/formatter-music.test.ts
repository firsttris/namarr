import { describe, expect, it } from "vitest";
import { formatPath, MUSIC_PRESETS, PRESETS } from "../src/formatter/index.ts";
import type { MediaCandidate, Parsed } from "../src/types.ts";

const parsed = (): Parsed => ({
  kind: { value: "track", confidence: 0.9 },
  title: "x",
  episodes: [],
  release: { languages: [] },
  music: { folder: "f", tags: {}, names: {} },
});
const album = (extra: Partial<MediaCandidate> = {}): MediaCandidate => ({
  provider: "musicbrainz",
  id: "1",
  kind: "album",
  title: "The Wall",
  artist: "Pink Floyd",
  year: 1979,
  discCount: 1,
  ...extra,
});
const name = (template: string, match: MediaCandidate, position: number, disc = 1, title = "Hey You", original = "x.flac") =>
  formatPath(template, { parsed: parsed(), match, track: { position, disc, title }, original });

describe("Formate für Musik", () => {
  it("Jellyfin: Künstler/Album (Jahr)/NN - Titel; Mehr-CD-Alben mit Disc-Ordnern", () => {
    expect(name(PRESETS.jellyfin!.album, album(), 3)).toBe("Pink Floyd/The Wall (1979)/03 - Hey You.flac");
    expect(name(PRESETS.jellyfin!.album, album({ discCount: 2 }), 3, 2)).toBe("Pink Floyd/The Wall (1979)/Disc 2/03 - Hey You.flac");
  });

  it("Plex: eine Mappe, die CD-Nummer steht vor der Titelnummer", () => {
    expect(name(PRESETS.plex!.album, album(), 3)).toBe("Pink Floyd/The Wall (1979)/03 - Hey You.flac");
    expect(name(PRESETS.plex!.album, album({ discCount: 2 }), 3, 2)).toBe("Pink Floyd/The Wall (1979)/203 - Hey You.flac");
  });

  it("Navidrome: nur Tags zählen, die Mappe ist eine, die CD steht im Dateinamen", () => {
    const t = MUSIC_PRESETS.navidrome!.album;
    expect(name(t, album(), 3)).toBe("Pink Floyd/The Wall (1979)/03 - Hey You.flac");
    expect(name(t, album({ discCount: 2 }), 3, 2)).toBe("Pink Floyd/The Wall (1979)/2-03 - Hey You.flac");
  });

  it("Compilation: Ordner unter dem Album-Künstler, Titel mit eigenem Künstler", () => {
    const comp = album({ title: "Awesome Mix", artist: "Various Artists", year: 2014 });
    expect(
      formatPath("{albumartist}/{album}/{track} - {artist} - {title}", {
        parsed: parsed(),
        match: comp,
        track: { position: 1, disc: 1, title: "Hooked", artist: "Blue Swede" },
        original: "a.mp3",
      }),
    ).toBe("Various Artists/Awesome Mix/01 - Blue Swede - Hooked.mp3");
  });

  it("verbotene Zeichen in Titeln werden ersetzt", () => {
    expect(name(PRESETS.jellyfin!.album, album({ title: "AC/DC: Live?" }), 1, 1, "T/N")).not.toMatch(/Live\?|T\/N/);
  });
});
