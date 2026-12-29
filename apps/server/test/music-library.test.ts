import * as fs from "node:fs/promises";
import * as path from "node:path";
import { writeTags } from "@namarr/core/tags";
import { listAlbums, listLibraryFiles, listLibraryTitles, setSettings, tracksOfAlbum } from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { albumCover, albumDetail, albumOverview } from "~/server/music-overview.server";
import { goodTags, RELEASE, TRACKS, type World, world } from "./music-library";

let w: World;
beforeEach(async () => {
  w = await world();
});
afterEach(() => w.cleanUp());

const albums = () => listAlbums(w.db, [w.music]);
const only = () => {
  const [album, ...more] = albums();
  expect(more).toEqual([]);
  return album!;
};
const listing = async () =>
  Promise.all(
    (await fs.readdir(w.music, { recursive: true })).sort().map(async (f) => `${f}:${(await fs.stat(path.join(w.music, f))).mtimeMs}`),
  );
const ALBUM = "The Sample Band/First Light (2019)";

describe("Musik in der Mediathek: Scan", () => {
  it("liest die Alben der Musikordner und ändert nichts auf der Platte", async () => {
    for (const n of [1, 2, 4]) await w.track(ALBUM, n);
    const before = await listing();
    await w.scan();
    expect(only()).toMatchObject({ title: "First Light", artist: "The Sample Band", year: 2019, songs: 3, formats: ["flac"] });
    expect(await listing()).toEqual(before);
    // Albums stand apart: nothing that lists films or series sees them
    expect(listLibraryTitles(w.db)).toEqual([]);
    expect(listLibraryFiles(w.db)).toEqual([]);
  });

  it("sagt bei einem sicheren Treffer, was fehlt", async () => {
    for (const n of [1, 2, 4]) await w.track(ALBUM, n);
    await w.scan();
    expect(only()).toMatchObject({ sure: true, releaseId: RELEASE, songs: 3, total: 4, missing: 1, duplicates: 0 });
  });

  it("behauptet ohne sicheren Treffer nicht, dass etwas fehlt", async () => {
    // Neither lengths nor an ID: the editions of an album cannot be told apart
    for (const n of [1, 2]) await w.put(`${ALBUM}/0${n}.flac`, goodTags(n));
    await w.scan();
    expect(only()).toMatchObject({ sure: false, total: null, missing: 0, songs: 2 });
  });

  it("nimmt die MusicBrainz-ID aus den Tags oder dem Ordnernamen vor jeder Suche", async () => {
    await w.put(`A/x/01.flac`, goodTags(1, { album: "Ganz anders", releaseId: RELEASE }));
    await w.put(`B/Whatever [mbid-${RELEASE}]/02 - Morning Run.flac`, {
      album: null,
      title: null,
      artist: null,
      albumArtist: null,
      releaseId: null,
      date: null,
    });
    await w.scan();
    expect(only()).toMatchObject({ sure: true, releaseId: RELEASE, title: "First Light", songs: 2, missing: 2 });
  });

  it("liest beim nächsten Mal nur, was neu oder geändert ist", async () => {
    const [one] = [await w.track(ALBUM, 1), await w.track(ALBUM, 2)];
    await w.scan();
    expect(w.read).toHaveLength(2);
    w.read.length = 0;
    await w.scan();
    expect(w.read).toEqual([]);
    await fs.utimes(one!, new Date(), new Date(Date.now() + 5000));
    await w.track(ALBUM, 3);
    await w.scan();
    expect(w.read).toHaveLength(2);
    expect(only().songs).toBe(3);
  });

  it("legt Disc-Unterordner zu einem Album zusammen", async () => {
    await w.track(`${ALBUM}/CD 1`, 1, { disc: 1 });
    await w.track(`${ALBUM}/CD 2`, 2, { disc: 2 });
    await w.scan();
    expect(only()).toMatchObject({ songs: 2, folders: [path.join(w.music, ALBUM)] });
  });

  it("hält einen Sampler mit vielen Künstlern zusammen", async () => {
    for (const [i, artist] of ["Anna", "Bert", "Clara", "Dora"].entries())
      await w.put(`Sampler/Sommer (2001)/0${i + 1}.flac`, {
        album: "Sommer",
        artist: [artist],
        albumArtist: null,
        title: `Lied ${i}`,
        track: i + 1,
        date: "2001",
        releaseId: null,
      });
    await w.scan();
    expect(only()).toMatchObject({ compilation: true, artist: "Various Artists", songs: 4 });
  });

  it("zählt dasselbe Album in zwei Ordnern als doppelte Lieder eines Albums", async () => {
    for (const n of [1, 2]) await w.track(ALBUM, n);
    await w.track("Alt/First Light", 1);
    await w.scan();
    expect(only()).toMatchObject({ songs: 2, duplicates: 1, total: 4, missing: 2 });
    expect(tracksOfAlbum(w.db, only().id)).toHaveLength(3);
  });

  it("lässt alles stehen, wenn der Ordner weg ist oder leer dasteht", async () => {
    await w.track(ALBUM, 1);
    await w.scan();
    const away = `${w.music}-away`;
    await fs.rename(w.music, away);
    await w.scan();
    expect(only().songs).toBe(1);
    // An unplugged drive often leaves its empty mount point behind
    await fs.mkdir(w.music);
    await w.scan();
    expect(only().songs).toBe(1);
    await fs.rmdir(w.music);
    await fs.rename(away, w.music);
    await w.scan();
    expect(only().songs).toBe(1);
  });

  it("nimmt heraus, was wirklich gelöscht ist", async () => {
    const one = await w.track(ALBUM, 1);
    await w.track(ALBUM, 2);
    await w.track("Other/Other (2000)", 3, { album: "Other" });
    await w.scan();
    await fs.rm(one);
    await fs.rm(path.join(w.music, "Other"), { recursive: true });
    await w.scan();
    expect(only()).toMatchObject({ title: "First Light", songs: 1 });
  });

  it("nimmt die Alben eines Ordners heraus, der kein Musikordner mehr ist", async () => {
    await w.track(ALBUM, 1);
    await w.scan();
    const other = path.join(w.tmp, "other");
    await fs.mkdir(other);
    setSettings(w.db, { folders: [{ path: other, name: "other", kind: "music" }] });
    w.library.start(other);
    await w.library.idle();
    expect(albums()).toEqual([]);
  });

  it("zeigt die Alben ohne Netz und schlägt sie später nach", async () => {
    w.online = false;
    for (const n of [1, 2]) await w.track(ALBUM, n);
    await w.scan();
    expect(only()).toMatchObject({ title: "First Light", songs: 2, total: null, lookedUp: null });
    w.online = true;
    await w.scan();
    expect(only()).toMatchObject({ sure: true, total: 4, missing: 2 });
  });

  it("meldet fehlende Tags, unabhängig davon, was die Quelle sagt", async () => {
    await w.track(ALBUM, 1, { title: "opening" });
    await w.track(ALBUM, 2, { artist: null, albumArtist: null });
    await w.scan();
    expect(only().tagsMissing).toBe(1);
  });

  it("meldet eine kaputte Datei als defekt", async () => {
    await w.track(ALBUM, 1);
    await fs.writeFile(path.join(w.music, ALBUM, "02 - kaputt.flac"), "not a flac");
    await w.scan();
    expect(only().damaged).toBe(1);
  });

  it("findet das Cover im Ordner oder in den Dateien", async () => {
    await w.track(ALBUM, 1);
    await w.scan();
    expect(only()).toMatchObject({ coverFile: null });
    // No file of the album changes: the picture must be noticed all the same
    await fs.writeFile(path.join(w.music, ALBUM, "Folder.JPG"), "jpg");
    await w.scan();
    expect(only().coverFile).toBe(path.join(w.music, ALBUM, "Folder.JPG"));
  });

  it("merkt sich, welche Datei anders heißen müsste", async () => {
    await w.track(ALBUM, 1);
    await w.put(`${ALBUM}/track two.flac`, goodTags(2), TRACKS[1]![1]);
    await w.scan();
    expect(only().wrongNames).toBeGreaterThan(0);
    const wrong = tracksOfAlbum(w.db, only().id).find((t) => t.path.endsWith("track two.flac"));
    expect(wrong?.wrongTarget).toMatch(/02 - Morning Run\.flac$/);
  });

  it("nimmt lose Dateien im Musikordner selbst ohne Albumtag nicht als Album", async () => {
    await w.put("single.flac", { album: null, releaseId: null });
    await w.scan();
    expect(albums()).toEqual([]);
  });
});

describe("Musik in der Mediathek: Nachschlagen", () => {
  it("legt zwei Ordner derselben Veröffentlichung zusammen, auch nach dem nächsten Scan", async () => {
    for (const n of [1, 2]) await w.track(ALBUM, n);
    await w.track("Alt/First Light [2011]", 1, { album: "First Light (Remaster)", date: "2011" });
    await w.track("Alt/First Light [2011]", 2, { album: "First Light (Remaster)", date: "2011" });
    await w.scan();
    expect(only()).toMatchObject({ sure: true, songs: 2, duplicates: 2 });
    await fs.utimes(path.join(w.music, "Alt/First Light [2011]/01 - Opening.flac"), new Date(), new Date(Date.now() + 5000));
    await w.scan();
    expect(only()).toMatchObject({ songs: 2, duplicates: 2 });
  });

  it("fragt nach einem gefundenen Album nicht noch einmal", async () => {
    for (const n of [1, 2]) await w.track(ALBUM, n);
    let asked = 0;
    const search = w.provider.searchAlbum.bind(w.provider);
    w.provider.searchAlbum = async (q) => {
      asked++;
      return search(q);
    };
    await w.scan();
    const first = asked;
    expect(first).toBeGreaterThan(0);
    await w.scan();
    expect(asked).toBe(first);
  });

  it("hört nach einigen Alben ohne Antwort auf zu fragen", async () => {
    for (let i = 0; i < 6; i++) await w.track(`Band ${i}/Album ${i}`, 1, { album: `Album ${i}`, artist: [`Band ${i}`] });
    let asked = 0;
    w.provider.searchAlbum = async () => {
      asked++;
      throw new Error("offline");
    };
    await w.scan();
    expect(albums()).toHaveLength(6);
    expect(albums().filter((a) => a.lookedUp)).toEqual([]);
    expect(asked).toBeLessThan(6);
  });
});

describe("Alben für die Seiten", () => {
  const detail = async () => albumDetail(w.db, only().id)!;

  it("listet jedes Lied der Veröffentlichung, auch das fehlende", async () => {
    for (const n of [1, 2]) await w.track(ALBUM, n);
    await w.track("Alt/First Light", 1);
    await w.scan();
    const songs = (await detail()).songList.map((s) => [s.number, s.title, s.state, s.files.length]);
    expect(songs).toEqual([
      [1, "Opening", "copies", 2],
      [2, "Morning Run", "ok", 1],
      [3, "Long Way Home", "missing", 0],
      [4, "Last Light", "missing", 0],
    ]);
  });

  it("gibt das Cover nur aus dem Musikordner heraus", async () => {
    await w.track(ALBUM, 1);
    await fs.writeFile(path.join(w.tmp, "secret.jpg"), Buffer.from([0xff, 0xd8, 0xff, 1]));
    await fs.symlink(path.join(w.tmp, "secret.jpg"), path.join(w.music, ALBUM, "cover.jpg"));
    await w.scan();
    // The picture inside the file is left, the linked one is not read
    expect(await albumCover(w.db, only().id)).toMatchObject({ type: "image/png" });
    await fs.rm(path.join(w.music, ALBUM, "cover.jpg"));
    await fs.writeFile(path.join(w.music, ALBUM, "cover.jpg"), Buffer.from([0xff, 0xd8, 0xff, 2]));
    await w.scan();
    expect(await albumCover(w.db, only().id)).toMatchObject({ type: "image/jpeg" });
    // A link put there after the scan leads out of the folder too
    await fs.rm(path.join(w.music, ALBUM, "cover.jpg"));
    await fs.symlink(path.join(w.tmp, "secret.jpg"), path.join(w.music, ALBUM, "cover.jpg"));
    expect(await albumCover(w.db, only().id)).toMatchObject({ type: "image/png" });
  });

  it("zeigt nichts von Alben eines Ordners, der kein Musikordner mehr ist", async () => {
    await w.track(ALBUM, 1);
    await w.scan();
    const id = only().id;
    setSettings(w.db, { folders: [] });
    expect(albumOverview(w.db)).toEqual([]);
    expect(albumDetail(w.db, id)).toBeNull();
    expect(await albumCover(w.db, id)).toBeUndefined();
  });

  it("behält Ignorieren, wenn die Tags neu geschrieben werden", async () => {
    const one = await w.put(`${ALBUM}/01.flac`, goodTags(1));
    await w.scan();
    w.library.setIgnored(only().id, true);
    await w.library.idle();
    await writeTags(one!, { album: "First Light (Deluxe)" });
    await w.scan();
    expect(only()).toMatchObject({ ignored: true, title: "First Light (Deluxe)" });
  });

  it("nimmt das gewählte Album, wenn das Gefundene falsch war", async () => {
    await w.put("X/y/01.flac", goodTags(1, { album: "Nothing Like It", artist: ["Nobody"], albumArtist: ["Nobody"] }));
    await w.scan();
    expect(only().sure).toBe(false);
    await w.library.assign(only().id, RELEASE);
    await w.scan();
    expect(only()).toMatchObject({ sure: true, manual: true, title: "First Light", total: 4 });
  });
});

describe("Musik in der Mediathek: nach einem Lauf", () => {
  const paths = () => albums().flatMap((a) => tracksOfAlbum(w.db, a.id).map((t) => path.relative(w.music, t.path)));

  it("vergisst nicht, was während eines Scans dazukam", async () => {
    await w.track(ALBUM, 1);
    let late: Promise<void> | undefined;
    w.onRead = () => {
      late ??= w.track("Zweites/Album", 2, { album: "Zweites" }).then((file) => w.library.touched([file]));
      return late;
    };
    await w.scan();
    await w.library.idle();
    expect(paths()).toHaveLength(2);
  });

  it("liest nur die Albumordner der berührten Dateien", async () => {
    await w.track(ALBUM, 1);
    await w.track("Other/Other (2000)", 1, { album: "Other" });
    await w.scan();
    w.read.length = 0;
    const two = await w.track(ALBUM, 2);
    await w.track("Other/Other (2000)", 2, { album: "Other" });
    w.library.touched([two]);
    await w.library.idle();
    expect(w.read).toEqual([two]);
    expect(paths()).toHaveLength(3);
  });

  it("nimmt heraus, was aus einem berührten Ordner weggezogen ist, und behält Ignorieren", async () => {
    const one = await w.put("Old/a/01.flac", goodTags(1));
    await w.scan();
    w.library.setIgnored(only().id, true);
    const moved = path.join(w.music, "New/a/01.flac");
    await fs.mkdir(path.dirname(moved), { recursive: true });
    await fs.rename(one, moved);
    w.library.touched([one, moved]);
    await w.library.idle();
    expect(only().ignored).toBe(true);
    expect(paths()).toEqual(["New/a/01.flac"]);
  });

  it("tut nichts, wenn keine berührte Datei Musik ist", async () => {
    await w.track(ALBUM, 1);
    await w.scan();
    w.read.length = 0;
    await w.track(ALBUM, 2);
    w.library.touched([path.join(w.music, ALBUM, "info.nfo"), path.join(w.tmp, "film.mkv")]);
    await w.library.idle();
    expect(w.read).toEqual([]);
  });
});

describe("Musik in der Mediathek: was der Scan nicht wiederholt oder verwechselt", () => {
  it("liest lose Dateien ohne Albumtag im Musikordner nur einmal", async () => {
    await w.put("single.flac", { album: null, releaseId: null });
    await w.scan();
    expect(w.read).toHaveLength(1);
    w.read.length = 0;
    await w.scan();
    expect(w.read).toEqual([]);
    expect(albums()).toEqual([]);
  });

  it.each(["tail.m4a", "rich.ogg", "rich.opus"])("zählt ein Bild in %s als Cover", async (name) => {
    const file = path.join(w.music, "A/B", `01${path.extname(name)}`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.copyFile(path.join(import.meta.dirname, "../../../packages/core/test/fixtures/tags", name), file);
    await w.scan();
    expect(only().embedded).toBe(true);
  });

  it("lädt für die Liste keine Titellisten", async () => {
    await w.track(ALBUM, 1);
    await w.scan();
    expect(Object.keys(only())).not.toContain("release");
  });
});

describe("Musik in der Mediathek: Ereignisse und Bilder", () => {
  it("lässt die Version eines Covers, wie sie ist, solange das Bild dasselbe ist", async () => {
    await w.track(ALBUM, 1);
    const picture = path.join(w.music, ALBUM, "cover.jpg");
    await fs.writeFile(picture, Buffer.from([0xff, 0xd8, 0xff, 1]));
    await w.scan();
    const [first, written] = [albumOverview(w.db)[0]!.version, only().updatedAt];
    await new Promise((r) => setTimeout(r, 5));
    await w.scan();
    expect(albumOverview(w.db)[0]!.version).toBe(first);
    // Nothing changed, nothing is written
    expect(only().updatedAt).toEqual(written);
    await fs.writeFile(picture, Buffer.from([0xff, 0xd8, 0xff, 1, 2]));
    await w.scan();
    expect(albumOverview(w.db)[0]!.version).not.toBe(first);
  });

  it("gibt dem eingebetteten Bild eine eigene Version", async () => {
    const file = await w.track(ALBUM, 1);
    await w.scan();
    const first = albumOverview(w.db)[0]!.version;
    await fs.utimes(file!, new Date(), new Date(Date.now() + 5000));
    await w.scan();
    expect(albumOverview(w.db)[0]!.version).not.toBe(first);
  });

  it("meldet beim ersten Einlesen nicht jeden Ordner einzeln", async () => {
    for (let i = 0; i < 25; i++) await w.track(`Band/Album ${i}`, 1, { album: `Album ${i}` });
    let told = 0;
    w.bus.subscribe((e) => {
      if (e.type === "library.updated") told++;
    });
    await w.scan();
    // Once while reading, once at its end, once after the lookups
    expect(told).toBeLessThanOrEqual(4);
    expect(told).toBeGreaterThan(0);
  });

  it("liest bei Musikordnern ineinander nur für den innersten", async () => {
    const inner = path.join(w.music, "inner");
    await fs.mkdir(inner);
    setSettings(w.db, {
      folders: [
        { path: w.music, name: "music", kind: "music" },
        { path: inner, name: "inner", kind: "music" },
      ],
    });
    const file = await w.track("inner/Band/Album", 1);
    w.library.touched([file!]);
    await w.library.idle();
    expect(listAlbums(w.db, [w.music])).toEqual([]);
    expect(listAlbums(w.db, [inner])).toHaveLength(1);
  });
});
