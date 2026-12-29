import * as fs from "node:fs";
import * as path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { writeTags } from "../../../packages/core/src/tags/index.ts";

/**
 * Fake downloads for the README pictures (scripts/screenshots.spec.ts), fresh on every run: a
 * season in the downloads, a movie and a series for the download-client hook, and a library of films,
 * series and albums with a few things wrong in it. The covers are drawn here: no real artwork.
 * The folder is /data like in a container, so the paths in the pictures read as in real use;
 * SHOTS_DATA puts it elsewhere.
 */
export const shotsData = path.resolve(process.env.SHOTS_DATA ?? "/data");
export const shotsConfig = path.resolve("e2e/.tmp/shots-config");
export const shotsFfprobe = path.join(shotsConfig, "ffprobe");

/** Albums of invented bands; the first is the one of the demo catalog, the others are listed by their tags. */
const ALBUMS = [
  {
    artist: "The Sample Band",
    album: "First Light",
    year: "2019",
    songs: ["Opening", "Morning Run", "Long Way Home"],
    releaseId: "5f3a6d0c-1b52-4e0f-9a4e-0d6e8f4b1c01",
    colors: [0xf2a65a, 0x6d2e5b],
  },
  {
    artist: "Paper Harbour",
    album: "Low Tide",
    year: "2021",
    songs: ["Pier", "Salt", "Driftwood", "Lanterns"],
    colors: [0x7fd1c7, 0x14324a],
  },
  {
    artist: "Nora Field",
    album: "Small Rooms",
    year: "2023",
    songs: ["Window", "Kettle", "Stairs"],
    colors: [0xf6d77a, 0x8a3b2a],
  },
  {
    artist: "Glass Orchard",
    album: "Northbound",
    year: "2017",
    songs: ["Departure", "Frost", "Signal", "Arrival"],
    colors: [0xc3b5f5, 0x26215c],
  },
  { artist: "The Quiet Meters", album: "Static Garden", year: "2015", songs: ["Seed", "Hum", "Bloom"], colors: [0xb7e08a, 0x1f4a35] },
];

/**
 * Stands in for ffprobe, which would call the fake files (a few letters each) damaged: every video is
 * 1080p with German and English sound, as long as an episode of its series.
 */
function fakeFfprobe() {
  const json = (seconds: number) =>
    JSON.stringify({
      streams: [
        { index: 0, codec_type: "video", codec_name: "h264", width: 1920, height: 1080 },
        { index: 1, codec_type: "audio", codec_name: "eac3", channels: 6, tags: { language: "ger" } },
        { index: 2, codec_type: "audio", codec_name: "eac3", channels: 6, tags: { language: "eng" } },
        { index: 3, codec_type: "subtitle", codec_name: "subrip", tags: { language: "ger" } },
      ],
      format: { duration: String(seconds) },
    });
  const script = `#!/bin/sh
for file; do :; done
case "$file" in
  *Frieren*) echo '${json(24 * 60)}' ;;
  *Office*) echo '${json(30 * 60)}' ;;
  *) echo '${json(50 * 60)}' ;;
esac
`;
  fs.writeFileSync(shotsFfprobe, script, { mode: 0o755 });
}

/** A square PNG: a gradient with a disc, so that the album tiles differ. */
function cover([from, to]: number[], disc: number): Buffer {
  const size = 600;
  const rgb = (c: number) => [(c >> 16) & 255, (c >> 8) & 255, c & 255];
  const [a, b] = [rgb(from!), rgb(to!)];
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const inside = Math.hypot(x - 150 - disc * 75, y - 390 + disc * 45) < 130 + disc * 12;
      const t = inside ? 1 - (x + y) / (2 * size) : (x + y) / (2 * size);
      for (let i = 0; i < 3; i++) raw[y * (size * 3 + 1) + 1 + x * 3 + i] = a[i]! + (b[i]! - a[i]!) * t;
    }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 2, 0, 0, 0]);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** What the library page shows: complete, incomplete, twice there and wrongly named. */
function library(write: (file: string) => void) {
  const episodes = (show: string, season: number, titles: string[]) => {
    const s = String(season).padStart(2, "0");
    titles.forEach((title, i) => {
      const e = String(i + 1).padStart(2, "0");
      write(`media/tv/${show}/Season ${s}/${show} - S${s}E${e} - ${title}.mkv`);
    });
  };
  episodes("Severance (2022)", 1, [
    "Gute Neuigkeiten über die Hölle",
    "Halb-Lokal",
    "In Perpetuity",
    "Der Du-Du",
    "Die Falle der Gänsehaut",
    "Versteckte Spiele",
    "Abwehr",
    "Was ist für das Frühstück",
    "Wir sind wir",
  ]);
  episodes("The Office (2001)", 1, ["Downsize", "Work Experience", "The Quiz", "Training", "New Girl", "Judgement"]);
  episodes(
    "Frieren (2023)",
    1,
    Array.from({ length: 28 }, (_, i) => `Episode ${i + 1}`),
  );
  for (const film of ["Das Boot (1981)", "Dune (2021)"]) write(`media/movies/${film}/${film}.mkv`);
  write("media/movies/Dune (2021)/Dune.2021.German.720p.WEB.mkv");
  write("media/movies/The.Matrix.1999.German.1080p.BluRay/The.Matrix.1999.German.1080p.BluRay.mkv");
}

async function music() {
  const source = path.resolve("../../packages/core/test/fixtures/tags/rich.flac");
  for (const [n, a] of ALBUMS.entries()) {
    const dir = path.join(shotsData, "media/music", a.artist, `${a.album} (${a.year})`);
    fs.mkdirSync(dir, { recursive: true });
    for (const [i, title] of a.songs.entries()) {
      const file = path.join(dir, `0${i + 1} - ${title}.flac`);
      fs.copyFileSync(source, file);
      const artist = [a.artist];
      await writeTags(file, {
        title,
        artist,
        albumArtist: artist,
        album: a.album,
        track: i + 1,
        date: a.year,
        releaseId: a.releaseId ?? null,
      });
    }
    for (const name of fs.readdirSync(dir)) if (name.includes(".namarr-bak-")) fs.rmSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, "cover.png"), cover(a.colors, n));
  }
}

export default async function setup() {
  for (const dir of [shotsData, shotsConfig]) fs.rmSync(dir, { recursive: true, force: true });
  const write = (file: string) => {
    fs.mkdirSync(path.dirname(path.join(shotsData, file)), { recursive: true });
    fs.writeFileSync(path.join(shotsData, file), `fake ${path.basename(file)}`);
  };
  const season = "downloads/tv/Severance.S02.German.DL.1080p.WEB-GRP";
  for (let e = 1; e <= 7; e++) write(`${season}/Severance.S02E0${e}.German.DL.1080p.WEB.h264-GRP.mkv`);
  write(`${season}/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.de.srt`);
  write(`${season}/Severance.S02E01.sample.mkv`);
  write("hook/Dune.Part.Two.2024.2160p.UHD.BluRay.x265-GRP/Dune.Part.Two.2024.2160p.UHD.BluRay.x265-GRP.mkv");
  write("hook/The.Office.US.S03.720p.WEB.x264-GRP/The.Office.US.S03E01.720p.WEB.x264-GRP.mkv");
  write("hook/The.Office.US.S03.720p.WEB.x264-GRP/The.Office.US.S03E02.720p.WEB.x264-GRP.mkv");
  write("hook/Dark.S01.German.DL.1080p.WEB-GRP/Dark.S01E01.German.DL.1080p.WEB.h264-GRP.mkv");
  write("hook/Dark.S01.German.DL.1080p.WEB-GRP/Dark.S01E02.German.DL.1080p.WEB.h264-GRP.mkv");
  for (const dir of ["downloads/movies", "media/tv", "media/movies"]) fs.mkdirSync(path.join(shotsData, dir), { recursive: true });
  library(write);
  await music();
  fs.mkdirSync(shotsConfig, { recursive: true });
  fakeFfprobe();
}

if (import.meta.main) await setup();
